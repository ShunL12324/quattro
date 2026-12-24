//! WeChat as Tencent's iLink Bot API offers it (the protocol behind WeChat "ClawBot"), after
//! @tencent-weixin/openclaw-weixin 2.4.10. Nothing of Quattro's rules is here.
//!
//! - Login: a QR code scanned with the phone gives a bot token, the API host and the owner's id.
//! - Receiving: a long poll (`getupdates`) with an opaque cursor.
//! - Sending: one item per message, with the `context_token` of the owner's latest message. Pushes
//!   are allowed for 24 h after it, about 10 of them (`ret = -2` past that).
//! - Media: AES-128-ECB, through the WeChat CDN.

use std::time::Duration;

use aes::Aes128;
use aes::cipher::{Array, BlockCipherDecrypt, BlockCipherEncrypt, KeyInit};
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;

const LOGIN_BASE_URL: &str = "https://ilinkai.weixin.qq.com";
const CDN_BASE_URL: &str = "https://novac2c.cdn.weixin.qq.com/c2c";
const BOT_TYPE: &str = "3";
const APP_ID: &str = "bot";
const CHANNEL_VERSION: &str = "2.4.10";
const BOT_AGENT: &str = "Quattro/1.0";

/// The token is dead: log in again.
const STALE_TOKEN: i64 = -14;
/// Outside the 24 h window, or the pushes for the owner's last message are used up.
const WINDOW_CLOSED: i64 = -2;

mod item {
    pub const TEXT: i64 = 1;
    pub const IMAGE: i64 = 2;
    pub const VOICE: i64 = 3;
    pub const FILE: i64 = 4;
    pub const VIDEO: i64 = 5;
}
mod media {
    pub const IMAGE: i64 = 1;
    pub const FILE: i64 = 3;
}

/// Longest text of one message.
pub const MAX_TEXT: usize = 4000;
/// Messages allowed after each one of the owner's; about 10 observed, so one below.
pub const MAX_SENT: i64 = 9;
/// And for how long after it.
pub const WINDOW: Duration = Duration::from_secs(24 * 3600);
pub const MAX_FILE: u64 = 100 * 1024 * 1024;

/// A logged-in account.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub token: String,
    /// Its API host.
    pub base: String,
    /// The one who scanned: the only one listened to.
    pub owner: String,
}

/// How far a login is.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// To be scanned with the phone (an SVG drawing).
    Qr(String),
    /// Scanned: to be confirmed on the phone.
    Scanned,
    /// The phone shows a number, which is wanted here.
    NeedCode,
}

/// One message of the stream.
#[derive(Clone, Debug, Default)]
pub struct Inbound {
    /// The same one when it is delivered again.
    pub id: String,
    pub from: String,
    /// With the transcripts of voice messages.
    pub text: String,
    /// When it was written, in milliseconds; 0: not told.
    pub at: i64,
    /// The text of the message it quotes; that one's id may be all there is.
    pub quoted: Option<String>,
    pub quoted_id: Option<String>,
    /// A voice message came without a transcript.
    pub unheard: bool,
    pub media: Vec<Media>,
    /// Needed to send anything back.
    pub reply_token: Option<String>,
    /// Our own message coming back.
    pub echo: bool,
}

/// A file the owner sent, fetched with `ILink::fetch`.
#[derive(Clone, Debug)]
pub struct Media {
    /// `None`: a picture or a film, which have no names.
    pub name: Option<String>,
    pub ext: &'static str,
    data: Value,
}

pub struct Batch {
    pub messages: Vec<Inbound>,
    pub cursor: String,
}

pub enum Outbound {
    Text(String),
    Image(Vec<u8>),
    File { name: String, bytes: Vec<u8> },
}

#[derive(Debug)]
pub enum Failed {
    /// Nothing more goes out until the owner writes again.
    WindowClosed,
    /// The token is dead: log in again.
    Expired,
    Other(anyhow::Error),
}

/// Nobody confirmed the login on the phone in time.
#[derive(Debug)]
pub struct NotScanned;

impl std::fmt::Display for NotScanned {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the QR code was not scanned and confirmed in time")
    }
}

impl std::error::Error for NotScanned {}

pub struct ILink {
    http: reqwest::Client,
    login: String,
    cdn: String,
}

impl Default for ILink {
    fn default() -> Self {
        Self::at(LOGIN_BASE_URL, CDN_BASE_URL)
    }
}

impl ILink {
    /// With other servers than Tencent's, for tests.
    pub fn at(login: &str, cdn: &str) -> Self {
        Self { http: reqwest::Client::new(), login: login.into(), cdn: cdn.into() }
    }

    fn headers(token: Option<&str>) -> reqwest::header::HeaderMap {
        use reqwest::header::{HeaderMap, HeaderValue};
        let v: Vec<u32> = CHANNEL_VERSION.split('.').map(|p| p.parse().unwrap_or(0)).collect();
        let version = ((v[0] & 0xff) << 16) | ((v[1] & 0xff) << 8) | (v[2] & 0xff);
        let mut uin = [0u8; 4];
        let _ = getrandom::fill(&mut uin);
        let mut h = HeaderMap::new();
        let mut put = |k: &'static str, val: String| {
            if let Ok(val) = HeaderValue::from_str(&val) {
                h.insert(k, val);
            }
        };
        put("Content-Type", "application/json".into());
        put("AuthorizationType", "ilink_bot_token".into());
        // a random uint32 as decimal text, base64 (as the official plugin does)
        put("X-WECHAT-UIN", B64.encode(u32::from_be_bytes(uin).to_string()));
        put("iLink-App-Id", APP_ID.into());
        put("iLink-App-ClientVersion", version.to_string());
        if let Some(t) = token {
            put("Authorization", format!("Bearer {t}"));
        }
        h
    }

    async fn call(
        &self,
        base: &str,
        endpoint: &str,
        body: Option<Value>,
        token: Option<&str>,
        timeout: Duration,
    ) -> Result<Value> {
        let url = format!("{}/{endpoint}", base.trim_end_matches('/'));
        let req = match body {
            Some(b) => self.http.post(&url).json(&b),
            None => self.http.get(&url),
        };
        let res = req.headers(Self::headers(token)).timeout(timeout).send().await?;
        let status = res.status();
        let text = res.text().await?;
        if !status.is_success() {
            bail!("{endpoint}: HTTP {status}: {}", text.chars().take(300).collect::<String>());
        }
        if text.trim().is_empty() {
            return Ok(json!({}));
        }
        // ids above 2^53 are kept exact as strings
        let quoted = quote_ids(&text);
        serde_json::from_str(&quoted).with_context(|| format!("{endpoint}: not JSON"))
    }

    fn base_info() -> Value {
        json!({ "channel_version": CHANNEL_VERSION, "bot_agent": BOT_AGENT })
    }

    async fn upload(&self, account: &Account, bytes: &[u8], media_type: i64) -> Result<(Value, usize)> {
        let mut key = [0u8; 16];
        let mut filekey = [0u8; 16];
        getrandom::fill(&mut key).map_err(|e| anyhow!("random: {e}"))?;
        getrandom::fill(&mut filekey).map_err(|e| anyhow!("random: {e}"))?;
        let filekey = hex(&filekey);
        let cipher = aes_encrypt(bytes, &key);
        let resp = self
            .call(
                &account.base,
                "ilink/bot/getuploadurl",
                Some(json!({
                    "filekey": filekey,
                    "media_type": media_type,
                    "to_user_id": account.owner,
                    "rawsize": bytes.len(),
                    "rawfilemd5": hex(&Md5::digest(bytes)),
                    "filesize": cipher.len(),
                    "no_need_thumb": true,
                    "aeskey": hex(&key),
                    "base_info": Self::base_info(),
                })),
                Some(&account.token),
                Duration::from_secs(15),
            )
            .await?;
        let url = match (resp["upload_full_url"].as_str(), resp["upload_param"].as_str()) {
            (Some(u), _) if !u.trim().is_empty() => u.trim().to_string(),
            (_, Some(p)) => {
                format!("{}/upload?encrypted_query_param={}&filekey={filekey}", self.cdn, urlencode(p))
            }
            _ => bail!("getuploadurl: no upload url"),
        };
        let mut last = anyhow!("upload failed");
        for _ in 0..3 {
            let res = self
                .http
                .post(&url)
                .header("Content-Type", "application/octet-stream")
                .body(cipher.clone())
                .timeout(Duration::from_secs(120))
                .send()
                .await;
            match res {
                Ok(r) if r.status().is_success() => {
                    let param = r
                        .headers()
                        .get("x-encrypted-param")
                        .and_then(|v| v.to_str().ok())
                        .context("CDN upload: no x-encrypted-param")?
                        .to_string();
                    // the official plugin sends base64 of the hex key text, not of the raw bytes
                    let media = json!({
                        "encrypt_query_param": param,
                        "aes_key": B64.encode(hex(&key)),
                        "encrypt_type": 1,
                    });
                    return Ok((media, cipher.len()));
                }
                Ok(r) if r.status().is_client_error() => bail!("CDN upload: HTTP {}", r.status()),
                Ok(r) => last = anyhow!("CDN upload: HTTP {}", r.status()),
                Err(e) => last = e.into(),
            }
        }
        Err(last)
    }

    async fn send_item(&self, account: &Account, reply_token: &str, item: Value) -> Result<(), Failed> {
        let mut id = [0u8; 8];
        let _ = getrandom::fill(&mut id);
        let resp = self
            .call(
                &account.base,
                "ilink/bot/sendmessage",
                Some(json!({
                    "msg": {
                        "from_user_id": "",
                        "to_user_id": account.owner,
                        "client_id": format!("quattro-{}", hex(&id)),
                        "message_type": 2,  // bot
                        "message_state": 2, // finished
                        "context_token": reply_token,
                        "item_list": [item],
                    },
                    "base_info": Self::base_info(),
                })),
                Some(&account.token),
                Duration::from_secs(15),
            )
            .await
            .map_err(Failed::Other)?;
        // HTTP 200 with a non-zero ret: the message was dropped
        match resp["ret"].as_i64().unwrap_or(0) {
            0 => Ok(()),
            WINDOW_CLOSED => Err(Failed::WindowClosed),
            STALE_TOKEN => Err(Failed::Expired),
            ret => Err(Failed::Other(anyhow!("sendmessage: ret={ret} {}", resp["errmsg"].as_str().unwrap_or("")))),
        }
    }

    /// Tells each step, and ends with the account. `codes`: what the owner typed at `NeedCode`.
    pub async fn login(
        &self,
        steps: impl Fn(Step) + Send + Sync,
        mut codes: mpsc::UnboundedReceiver<String>,
    ) -> Result<Account> {
        let fetch_qr = || async {
            let qr = self
                .call(
                    &self.login,
                    &format!("ilink/bot/get_bot_qrcode?bot_type={BOT_TYPE}"),
                    Some(json!({ "local_token_list": [] })),
                    None,
                    Duration::from_secs(15),
                )
                .await?;
            let content = qr["qrcode_img_content"].as_str().or(qr["qrcode"].as_str()).unwrap_or_default();
            let svg = qrcode::QrCode::new(content.as_bytes())
                .map_err(|e| anyhow!("QR code: {e:?}"))?
                .render::<qrcode::render::svg::Color>()
                .min_dimensions(200, 200)
                .quiet_zone(true)
                .build();
            steps(Step::Qr(svg));
            anyhow::Ok(qr["qrcode"].as_str().unwrap_or_default().to_string())
        };
        let mut qrcode = fetch_qr().await?;
        let mut base = self.login.clone();
        let mut code: Option<String> = None;
        let mut refreshes = 0;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8 * 60);
        while tokio::time::Instant::now() < deadline {
            let mut endpoint = format!("ilink/bot/get_qrcode_status?qrcode={}", urlencode(&qrcode));
            if let Some(c) = &code {
                endpoint.push_str(&format!("&verify_code={}", urlencode(c)));
            }
            let st = match self.call(&base, &endpoint, None, None, Duration::from_secs(35)).await {
                Ok(v) => v,
                // long-poll timeouts and gateway errors are routine: keep waiting
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
            };
            match st["status"].as_str().unwrap_or("") {
                "scaned" => {
                    code = None;
                    steps(Step::Scanned);
                }
                "need_verifycode" => {
                    steps(Step::NeedCode);
                    code = Some(codes.recv().await.context("login cancelled")?.trim().to_string());
                    continue;
                }
                "scaned_but_redirect" => {
                    if let Some(host) = st["redirect_host"].as_str() {
                        base = format!("https://{host}");
                    }
                }
                "expired" | "verify_code_blocked" => {
                    refreshes += 1;
                    if refreshes > 3 {
                        bail!(NotScanned);
                    }
                    code = None;
                    qrcode = fetch_qr().await?;
                    continue;
                }
                "confirmed" => {
                    let (Some(token), Some(owner)) = (st["bot_token"].as_str(), st["ilink_user_id"].as_str()) else {
                        bail!("confirmed without a token or user id");
                    };
                    let base = st["baseurl"].as_str().map(str::trim).filter(|b| !b.is_empty()).unwrap_or(&base);
                    return Ok(Account { token: token.into(), base: base.into(), owner: owner.into() });
                }
                _ => {}
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        bail!(NotScanned)
    }

    /// Waits for what comes after `cursor`, about 40 s at most.
    pub async fn poll(&self, account: &Account, cursor: &str) -> Result<Batch, Failed> {
        let resp = self
            .call(
                &account.base,
                "ilink/bot/getupdates",
                Some(json!({ "get_updates_buf": cursor, "base_info": Self::base_info() })),
                Some(&account.token),
                Duration::from_secs(45),
            )
            .await;
        let resp = match resp {
            Ok(r) => r,
            // a client-side timeout on the long poll only means "nothing new"
            Err(e) if e.downcast_ref::<reqwest::Error>().is_some_and(reqwest::Error::is_timeout) => {
                return Ok(Batch { messages: vec![], cursor: cursor.to_string() });
            }
            Err(e) => return Err(Failed::Other(e)),
        };
        if resp["errcode"].as_i64() == Some(STALE_TOKEN) || resp["ret"].as_i64() == Some(STALE_TOKEN) {
            return Err(Failed::Expired);
        }
        let ret = resp["ret"].as_i64().unwrap_or(0);
        let errcode = resp["errcode"].as_i64().unwrap_or(0);
        if ret != 0 || errcode != 0 {
            return Err(Failed::Other(anyhow!("getupdates: ret={ret} errcode={errcode}")));
        }
        let cursor = resp["get_updates_buf"].as_str().unwrap_or(cursor).to_string();
        let messages = resp["msgs"].as_array().map(|m| m.iter().map(inbound).collect()).unwrap_or_default();
        Ok(Batch { messages, cursor })
    }

    pub async fn fetch(&self, m: &Media) -> Result<Vec<u8>> {
        let media = &m.data["media"];
        let url = match media["full_url"].as_str() {
            Some(u) if !u.is_empty() => u.to_string(),
            _ => format!(
                "{}/download?encrypted_query_param={}",
                self.cdn,
                urlencode(media["encrypt_query_param"].as_str().unwrap_or(""))
            ),
        };
        let res = self.http.get(&url).timeout(Duration::from_secs(120)).send().await?;
        if !res.status().is_success() {
            bail!("CDN download: HTTP {}", res.status());
        }
        if res.content_length().is_some_and(|n| n > MAX_FILE + 16) {
            bail!("the file exceeds 100 MB");
        }
        let bytes = res.bytes().await?.to_vec();
        // an image's key may come apart from its media, as hex
        let key = match m.data["aeskey_hex"].as_str() {
            Some(h) => Some(unhex(h)?),
            None => media["aes_key"].as_str().map(parse_key).transpose()?,
        };
        match key {
            Some(k) => aes_decrypt(&bytes, &k),
            None => Ok(bytes),
        }
    }

    pub async fn send(&self, account: &Account, reply_token: &str, what: Outbound) -> Result<(), Failed> {
        let item = match what {
            Outbound::Text(text) => json!({ "type": item::TEXT, "text_item": { "text": text } }),
            Outbound::Image(bytes) => {
                let (media, size) = self.upload(account, &bytes, media::IMAGE).await.map_err(Failed::Other)?;
                json!({ "type": item::IMAGE, "image_item": { "media": media, "mid_size": size } })
            }
            Outbound::File { name, bytes } => {
                let (media, _) = self.upload(account, &bytes, media::FILE).await.map_err(Failed::Other)?;
                json!({ "type": item::FILE, "file_item": {
                    "media": media, "file_name": name, "len": bytes.len().to_string()
                } })
            }
        };
        self.send_item(account, reply_token, item).await
    }
}

/// One message of a `getupdates` answer.
fn inbound(m: &Value) -> Inbound {
    let mut text = Vec::new();
    let mut read = Inbound {
        id: m["message_id"].as_str().map_or_else(|| m["message_id"].to_string(), String::from),
        from: m["from_user_id"].as_str().unwrap_or("").to_string(),
        reply_token: m["context_token"].as_str().map(String::from),
        echo: m["message_type"].as_i64() == Some(2),
        at: m["create_time_ms"].as_i64().unwrap_or(0),
        ..Default::default()
    };
    for it in m["item_list"].as_array().into_iter().flatten() {
        let quoted = &it["ref_msg"];
        if let Some(t) = quoted["message_item"]["text_item"]["text"].as_str().or(quoted["title"].as_str()) {
            read.quoted = Some(t.into());
        }
        let id = quoted["svr_id"].as_str().or(quoted["message_item"]["msg_id"].as_str());
        read.quoted_id = id.map(String::from).or(read.quoted_id);
        let mut file = |name: Option<&str>, ext, of: &str| {
            let mut data = json!({ "media": it[of]["media"] });
            if let Some(key) = it[of]["aeskey"].as_str() {
                data["aeskey_hex"] = json!(key);
            }
            read.media.push(Media { name: name.map(String::from), ext, data });
        };
        match it["type"].as_i64() {
            Some(item::TEXT) => text.extend(it["text_item"]["text"].as_str()),
            Some(item::VOICE) => match it["voice_item"]["text"].as_str().filter(|t| !t.trim().is_empty()) {
                Some(t) => text.push(t),
                None => read.unheard = true,
            },
            Some(item::IMAGE) => file(None, "jpg", "image_item"),
            Some(item::FILE) => file(it["file_item"]["file_name"].as_str(), "bin", "file_item"),
            Some(item::VIDEO) => file(None, "mp4", "video_item"),
            _ => {}
        }
    }
    read.text = text.join("\n");
    read
}

/// Quotes ids of 16 digits and more, so that they stay exact.
fn quote_ids(text: &str) -> String {
    static IDS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#""(message_id|msg_id|svr_id)"\s*:\s*(\d{16,})"#).expect("id pattern")
    });
    IDS.replace_all(text, r#""$1":"$2""#).into_owned()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Result<[u8; 16]> {
    let bytes: Vec<u8> = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2).unwrap_or("zz"), 16))
        .collect::<Result<_, _>>()
        .context("not a hex key")?;
    bytes.try_into().map_err(|_| anyhow!("a key is 16 bytes"))
}

/// A media key arrives as base64 of the 16 raw bytes, or of their 32-character hex text.
fn parse_key(b64: &str) -> Result<[u8; 16]> {
    let raw = B64.decode(b64).context("not base64")?;
    match raw.len() {
        16 => Ok(raw.try_into().expect("16 bytes")),
        32 => unhex(std::str::from_utf8(&raw).context("not hex text")?),
        n => bail!("unexpected key length {n}"),
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// AES-128-ECB with PKCS#7 padding.
fn aes_encrypt(plain: &[u8], key: &[u8; 16]) -> Vec<u8> {
    let cipher = Aes128::new(&Array::from(*key));
    let pad = 16 - plain.len() % 16;
    let mut data = plain.to_vec();
    data.extend(std::iter::repeat_n(pad as u8, pad));
    for block in data.as_chunks_mut::<16>().0 {
        let mut b = Array::from(*block);
        cipher.encrypt_block(&mut b);
        *block = b.into();
    }
    data
}

fn aes_decrypt(data: &[u8], key: &[u8; 16]) -> Result<Vec<u8>> {
    if data.is_empty() || !data.len().is_multiple_of(16) {
        bail!("not AES blocks");
    }
    let cipher = Aes128::new(&Array::from(*key));
    let mut out = data.to_vec();
    for block in out.as_chunks_mut::<16>().0 {
        let mut b = Array::from(*block);
        cipher.decrypt_block(&mut b);
        *block = b.into();
    }
    let pad = *out.last().unwrap_or(&0) as usize;
    if pad == 0 || pad > 16 || out.len() < pad {
        bail!("bad padding");
    }
    out.truncate(out.len() - pad);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_round_trips_and_keys_parse_both_ways() {
        let key = [7u8; 16];
        for len in [0, 1, 15, 16, 17, 100] {
            let plain: Vec<u8> = (0..len).map(|i| i as u8).collect();
            let c = aes_encrypt(&plain, &key);
            assert_eq!(c.len() % 16, 0);
            assert_eq!(aes_decrypt(&c, &key).unwrap(), plain);
        }
        assert_eq!(parse_key(&B64.encode(key)).unwrap(), key);
        assert_eq!(parse_key(&B64.encode(hex(&key))).unwrap(), key);
    }

    #[test]
    fn long_ids_stay_exact_and_items_are_read() {
        let raw = r#"{"msgs":[{"message_id":12345678901234567890,"from_user_id":"o1","message_type":1,
            "context_token":"ct","item_list":[{"type":1,"text_item":{"text":"hi"}},
            {"type":3,"voice_item":{"text":"语音"},"ref_msg":{"title":"quattro #12 Icons"}},{"type":4,"file_item":{"file_name":"a.txt","media":{}}}]}]}"#;
        let v: Value = serde_json::from_str(&quote_ids(raw)).unwrap();
        let m = inbound(&v["msgs"][0]);
        assert_eq!(m.id, "12345678901234567890");
        assert_eq!(m.text, "hi\n语音");
        assert!(!m.unheard && !m.echo);
        assert_eq!(m.quoted.as_deref(), Some("quattro #12 Icons"));
        assert_eq!(m.media.len(), 1);
        assert_eq!(m.media[0].name.as_deref(), Some("a.txt"));
        assert_eq!(m.reply_token.as_deref(), Some("ct"));
    }
}
