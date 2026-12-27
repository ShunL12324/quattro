//! WeChat, through Tencent's iLink Bot API (the protocol behind WeChat "ClawBot"). Ported from the
//! cc-wechat plugin, which follows @tencent-weixin/openclaw-weixin 2.4.10.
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
use futures_util::future::BoxFuture;
use md5::{Digest, Md5};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::channel::{
    Auth, Batch, Caps, Channel, Inbound, LoginStep, MediaKind, MediaRef, Outbound, PollError, SendError,
};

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

pub struct WeChat {
    http: reqwest::Client,
}

impl WeChat {
    pub fn new() -> Self {
        Self { http: reqwest::Client::new() }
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
        let quoted = regex_quote_ids(&text);
        serde_json::from_str(&quoted).with_context(|| format!("{endpoint}: not JSON"))
    }

    fn base_info() -> Value {
        json!({ "channel_version": CHANNEL_VERSION, "bot_agent": BOT_AGENT })
    }

    async fn upload(&self, auth: &Auth, bytes: &[u8], media_type: i64) -> Result<(Value, usize)> {
        let (base, token) = account(auth)?;
        let mut key = [0u8; 16];
        let mut filekey = [0u8; 16];
        getrandom::fill(&mut key).map_err(|e| anyhow!("random: {e}"))?;
        getrandom::fill(&mut filekey).map_err(|e| anyhow!("random: {e}"))?;
        let filekey = hex(&filekey);
        let cipher = aes_encrypt(bytes, &key);
        let resp = self
            .call(
                base,
                "ilink/bot/getuploadurl",
                Some(json!({
                    "filekey": filekey,
                    "media_type": media_type,
                    "to_user_id": auth.owner,
                    "rawsize": bytes.len(),
                    "rawfilemd5": hex(&Md5::digest(bytes)),
                    "filesize": cipher.len(),
                    "no_need_thumb": true,
                    "aeskey": hex(&key),
                    "base_info": Self::base_info(),
                })),
                Some(token),
                Duration::from_secs(15),
            )
            .await?;
        let url = match (resp["upload_full_url"].as_str(), resp["upload_param"].as_str()) {
            (Some(u), _) if !u.trim().is_empty() => u.trim().to_string(),
            (_, Some(p)) => {
                format!("{CDN_BASE_URL}/upload?encrypted_query_param={}&filekey={filekey}", urlencode(p))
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

    async fn send_item(&self, auth: &Auth, reply_token: &str, item: Value) -> Result<(), SendError> {
        let (base, token) = account(auth).map_err(SendError::Other)?;
        let mut id = [0u8; 8];
        let _ = getrandom::fill(&mut id);
        let resp = self
            .call(
                base,
                "ilink/bot/sendmessage",
                Some(json!({
                    "msg": {
                        "from_user_id": "",
                        "to_user_id": auth.owner,
                        "client_id": format!("quattro-{}", hex(&id)),
                        "message_type": 2,  // bot
                        "message_state": 2, // finished
                        "context_token": reply_token,
                        "item_list": [item],
                    },
                    "base_info": Self::base_info(),
                })),
                Some(token),
                Duration::from_secs(15),
            )
            .await
            .map_err(SendError::Other)?;
        // HTTP 200 with a non-zero ret: the message was dropped
        match resp["ret"].as_i64().unwrap_or(0) {
            0 => Ok(()),
            WINDOW_CLOSED => Err(SendError::WindowClosed),
            STALE_TOKEN => Err(SendError::AuthStale),
            ret => Err(SendError::Other(anyhow!("sendmessage: ret={ret} {}", resp["errmsg"].as_str().unwrap_or("")))),
        }
    }

    async fn login_flow(
        &self,
        steps: mpsc::UnboundedSender<LoginStep>,
        mut codes: mpsc::UnboundedReceiver<String>,
    ) -> Result<Auth> {
        let fetch_qr = || async {
            let qr = self
                .call(
                    LOGIN_BASE_URL,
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
            let _ = steps.send(LoginStep::Qr { svg });
            anyhow::Ok(qr["qrcode"].as_str().unwrap_or_default().to_string())
        };
        let mut qrcode = fetch_qr().await?;
        let mut base = LOGIN_BASE_URL.to_string();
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
                    let _ = steps.send(LoginStep::Scanned);
                }
                "need_verifycode" => {
                    let _ = steps.send(LoginStep::NeedCode);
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
                        bail!("the QR code expired");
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
                    return Ok(Auth {
                        data: json!({ "token": token, "base": base, "bot": st["ilink_bot_id"] }),
                        owner: owner.to_string(),
                    });
                }
                _ => {}
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        bail!("login timed out")
    }

    async fn poll_once(&self, auth: &Auth, cursor: &str) -> Result<Batch, PollError> {
        let (base, token) = account(auth).map_err(PollError::Other)?;
        let resp = self
            .call(
                base,
                "ilink/bot/getupdates",
                Some(json!({ "get_updates_buf": cursor, "base_info": Self::base_info() })),
                Some(token),
                Duration::from_secs(45),
            )
            .await;
        let resp = match resp {
            Ok(r) => r,
            // a client-side timeout on the long poll only means "nothing new"
            Err(e) if e.downcast_ref::<reqwest::Error>().is_some_and(reqwest::Error::is_timeout) => {
                return Ok(Batch { messages: vec![], cursor: cursor.to_string() });
            }
            Err(e) => return Err(PollError::Other(e)),
        };
        if resp["errcode"].as_i64() == Some(STALE_TOKEN) || resp["ret"].as_i64() == Some(STALE_TOKEN) {
            return Err(PollError::AuthStale);
        }
        let ret = resp["ret"].as_i64().unwrap_or(0);
        let errcode = resp["errcode"].as_i64().unwrap_or(0);
        if ret != 0 || errcode != 0 {
            return Err(PollError::Other(anyhow!("getupdates: ret={ret} errcode={errcode}")));
        }
        let cursor = resp["get_updates_buf"].as_str().unwrap_or(cursor).to_string();
        let messages = resp["msgs"].as_array().map(|m| m.iter().map(inbound).collect()).unwrap_or_default();
        Ok(Batch { messages, cursor })
    }

    async fn fetch_media(&self, m: &MediaRef) -> Result<Vec<u8>> {
        let media = &m.data["media"];
        let url = match media["full_url"].as_str() {
            Some(u) if !u.is_empty() => u.to_string(),
            _ => format!(
                "{CDN_BASE_URL}/download?encrypted_query_param={}",
                urlencode(media["encrypt_query_param"].as_str().unwrap_or(""))
            ),
        };
        let res = self.http.get(&url).timeout(Duration::from_secs(120)).send().await?;
        if !res.status().is_success() {
            bail!("CDN download: HTTP {}", res.status());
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
}

impl Channel for WeChat {
    fn id(&self) -> &'static str {
        "wechat"
    }

    fn name(&self) -> &'static str {
        "WeChat"
    }

    fn caps(&self) -> Caps {
        Caps {
            plain_text: true,
            max_text: 4000,
            // about 10 observed (unofficial): kept below it
            pushes_per_inbound: Some(9),
            reply_window: Some(Duration::from_secs(24 * 3600)),
            max_file_bytes: 100 * 1024 * 1024,
        }
    }

    fn login(
        &self,
        steps: mpsc::UnboundedSender<LoginStep>,
        code: mpsc::UnboundedReceiver<String>,
    ) -> BoxFuture<'_, Result<Auth>> {
        Box::pin(self.login_flow(steps, code))
    }

    fn poll<'a>(&'a self, auth: &'a Auth, cursor: &'a str) -> BoxFuture<'a, Result<Batch, PollError>> {
        Box::pin(self.poll_once(auth, cursor))
    }

    fn send<'a>(
        &'a self,
        auth: &'a Auth,
        reply_token: &'a str,
        item: Outbound,
    ) -> BoxFuture<'a, Result<(), SendError>> {
        Box::pin(async move {
            let item = match item {
                Outbound::Text(text) => json!({ "type": item::TEXT, "text_item": { "text": text } }),
                Outbound::Image { bytes } => {
                    let (media, size) = self.upload(auth, &bytes, media::IMAGE).await.map_err(SendError::Other)?;
                    json!({ "type": item::IMAGE, "image_item": { "media": media, "mid_size": size } })
                }
                Outbound::File { name, bytes } => {
                    let (media, _) = self.upload(auth, &bytes, media::FILE).await.map_err(SendError::Other)?;
                    json!({ "type": item::FILE, "file_item": {
                        "media": media, "file_name": name, "len": bytes.len().to_string()
                    } })
                }
            };
            self.send_item(auth, reply_token, item).await
        })
    }

    fn fetch<'a>(&'a self, _auth: &'a Auth, media: &'a MediaRef) -> BoxFuture<'a, Result<Vec<u8>>> {
        Box::pin(self.fetch_media(media))
    }
}

/// The account's API host and token.
fn account(auth: &Auth) -> Result<(&str, &str)> {
    let base = auth.data["base"].as_str().context("no API host")?;
    let token = auth.data["token"].as_str().context("no token")?;
    Ok((base, token))
}

/// One message of a `getupdates` answer.
fn inbound(m: &Value) -> Inbound {
    let mut text = Vec::new();
    let mut media = Vec::new();
    let mut voice = false;
    let mut voice_without_text = false;
    let (mut quoted, mut quoted_id) = (None, None);
    for it in m["item_list"].as_array().into_iter().flatten() {
        let of = &it["ref_msg"];
        if let Some(t) = of["message_item"]["text_item"]["text"].as_str().or(of["title"].as_str()) {
            quoted = Some(t.to_string());
        }
        if let Some(id) = of["svr_id"].as_str().or(of["message_item"]["msg_id"].as_str()) {
            quoted_id = Some(id.to_string());
        }
        match it["type"].as_i64() {
            Some(item::TEXT) => {
                if let Some(t) = it["text_item"]["text"].as_str() {
                    text.push(t.to_string());
                }
            }
            Some(item::VOICE) => match it["voice_item"]["text"].as_str().filter(|t| !t.trim().is_empty()) {
                Some(t) => {
                    voice = true;
                    text.push(t.to_string());
                }
                None => voice_without_text = true,
            },
            Some(item::IMAGE) => {
                let img = &it["image_item"];
                let mut data = json!({ "media": img["media"] });
                if let Some(k) = img["aeskey"].as_str() {
                    data["aeskey_hex"] = json!(k);
                }
                media.push(MediaRef { kind: MediaKind::Image, name: None, data });
            }
            Some(item::FILE) => media.push(MediaRef {
                kind: MediaKind::File,
                name: it["file_item"]["file_name"].as_str().map(String::from),
                data: json!({ "media": it["file_item"]["media"] }),
            }),
            Some(item::VIDEO) => media.push(MediaRef {
                kind: MediaKind::Video,
                name: None,
                data: json!({ "media": it["video_item"]["media"] }),
            }),
            _ => {}
        }
    }
    let id = match &m["message_id"] {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    };
    Inbound {
        id,
        from: m["from_user_id"].as_str().unwrap_or("").to_string(),
        text: text.join("\n"),
        voice,
        voice_without_text,
        media,
        reply_token: m["context_token"].as_str().map(String::from),
        quoted,
        quoted_id,
        // our own pushes come back in the stream
        echo: m["message_type"].as_i64() == Some(2),
    }
}

/// Quotes 16+ digit ids so they survive as exact strings.
fn regex_quote_ids(text: &str) -> String {
    use std::sync::LazyLock;
    static IDS: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#""(message_id|msg_id|svr_id)"\s*:\s*(\d{16,})"#).expect("id pattern"));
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
    #[expect(clippy::cast_possible_truncation, reason = "from 1 to 16")]
    data.resize(plain.len() + pad, pad as u8);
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
        for len in [0u8, 1, 15, 16, 17, 100] {
            let plain: Vec<u8> = (0..len).collect();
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
            {"type":3,"voice_item":{"text":"语音"}},{"type":4,"file_item":{"file_name":"a.txt","media":{}}}]}]}"#;
        let v: Value = serde_json::from_str(&regex_quote_ids(raw)).unwrap();
        let m = inbound(&v["msgs"][0]);
        assert_eq!(m.id, "12345678901234567890");
        assert_eq!(m.text, "hi\n语音");
        assert!(m.voice && !m.echo && m.quoted.is_none() && m.quoted_id.is_none());
        assert_eq!(m.media.len(), 1);
        assert_eq!(m.media[0].name.as_deref(), Some("a.txt"));
        assert_eq!(m.reply_token.as_deref(), Some("ct"));
        // a quote brings the words, a title, or no more than an id
        let raw = r#"{"msgs":[{"item_list":[{"type":1,"text_item":{"text":"yes"},"ref_msg":{"title":"cut",
            "message_item":{"msg_id":98765432109876543210,"text_item":{"text":"the words"}}}}]},
            {"item_list":[{"type":1,"text_item":{"text":"yes"},"ref_msg":{"title":"a title"}}]},
            {"item_list":[{"type":1,"text_item":{"text":"yes"},"ref_msg":{"svr_id":98765432109876543210}}]}]}"#;
        let v: Value = serde_json::from_str(&regex_quote_ids(raw)).unwrap();
        let quote = |i: usize| {
            let m = inbound(&v["msgs"][i]);
            (m.quoted, m.quoted_id)
        };
        let id = Some("98765432109876543210".to_string());
        assert_eq!(quote(0), (Some("the words".into()), id.clone()));
        assert_eq!(quote(1), (Some("a title".into()), None));
        assert_eq!(quote(2), (None, id));
    }
}
