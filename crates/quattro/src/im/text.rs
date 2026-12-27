//! What the hub writes on an IM channel: markdown made plain (for channels that show text as is),
//! and the channel's own words — labels, command replies — in the boss's language (zh-CN or en,
//! set from the app). Agents' words are passed on as they wrote them.

use std::sync::LazyLock;

use regex::Regex;

/// Longest text the hub puts in one push (below every channel's limit, so it is one push).
pub const MAX_PUSH: usize = 3500;

/// The channel's own words in the boss's language.
#[derive(Clone, Copy)]
pub struct Words {
    zh: bool,
}

impl Words {
    pub fn new(lang: &str) -> Self {
        Self { zh: !lang.starts_with("en") }
    }

    fn pick(&self, zh: &str, en: &str) -> String {
        if self.zh { zh.into() } else { en.into() }
    }

    pub fn channel(&self, id: &str, name: &str) -> String {
        match id {
            "wechat" => self.pick("微信", "WeChat"),
            _ => name.to_string(),
        }
    }

    pub fn decision(&self) -> String {
        self.pick("待决定", "decision")
    }

    /// The mark on a decision's recommended option.
    pub fn recommended(&self) -> String {
        self.pick("（建议）", crate::app::RECOMMENDED)
    }

    pub fn reply_here(&self) -> String {
        self.pick("—— 直接回复即可", "— reply to answer")
    }

    pub fn elsewhere(&self, here: &str, id: &str) -> String {
        if self.zh {
            format!("—— 当前在 {here}；回 /{id} 内容 即可回复这个项目")
        } else {
            format!("— you're in {here}; reply with /{id} text to answer here")
        }
    }

    /// Under a push from a project with threads: a quote is sure to reach it.
    pub fn quote_here(&self) -> String {
        self.pick("—— 引用这条回复，就会回到这里", "— quote this message to answer it here")
    }

    /// The line back to the boss: where a text went.
    pub fn went(&self, chat: &str, n: usize, choice: Option<&str>, new: bool) -> String {
        let mut more = vec![];
        if new {
            more.push(self.pick("新开", "new"));
        }
        if n > 1 {
            more.push(if self.zh { format!("{n} 条") } else { format!("{n} messages") });
        }
        if let Some(c) = choice {
            more.push(if self.zh { format!("选了 {c}") } else { format!("picked {c}") });
        }
        match (more.is_empty(), self.zh) {
            (true, _) => format!("→ {chat}"),
            (_, true) => format!("→ {chat}（{}）", more.join("，")),
            (_, false) => format!("→ {chat} ({})", more.join(", ")),
        }
    }

    /// What a project's own chat is called beside its threads (`main` on an older paired computer).
    pub fn main_chat(&self, headquarters: bool) -> String {
        if headquarters { self.pick("主线", "Main thread") } else { "main".into() }
    }

    pub fn which_chat(&self) -> String {
        self.pick(
            "还没送出：这句是说给哪个的？回编号，或引用那边的一条消息：",
            "Not sent yet: which one is it for? Reply with its number, or quote a message from there:",
        )
    }

    pub fn or_new(&self) -> String {
        self.pick("+ 新开一个", "+ a new thread")
    }

    pub fn quote_unknown(&self) -> String {
        self.pick("认不出引用的是哪边的消息。", "I can't tell where the message you quoted is from.")
    }

    pub fn chat_closed(&self, chat: &str) -> String {
        if self.zh { format!("{chat} 已经关闭了。") } else { format!("{chat} is closed.") }
    }

    pub fn chat_gone(&self) -> String {
        self.pick(
            "那个已经关闭或不在了，这句还留着：换一个编号，或回 + 新开一个。",
            "That one is closed or gone. Your message is still kept: pick another number, or send + for a new thread.",
        )
    }

    /// Texts that waited too long for the boss to say where they go.
    pub fn not_placed(&self, previews: &[String]) -> String {
        if self.zh {
            let list: Vec<String> = previews.iter().map(|p| format!("「{p}」")).collect();
            format!("之前没说给哪个的话没有送出，需要的话请重发：{}", list.join(" "))
        } else {
            let list: Vec<String> = previews.iter().map(|p| format!("“{p}”")).collect();
            format!("Not sent, as you did not say which one it was for; resend if needed: {}", list.join(" "))
        }
    }

    pub fn still_kept(&self) -> String {
        self.pick("刚才那句还没送出，回编号就送。", "Your earlier message is still not sent: reply with a number.")
    }

    pub fn new_what(&self) -> String {
        self.pick("+ 后面写上要说的事，就新开一个。", "Write what it is about after the +, and a new thread begins.")
    }

    pub fn waits_for_you(&self) -> String {
        self.pick("等你的：", "Waiting for you:")
    }

    pub fn is_at_work(&self) -> String {
        self.pick("在做的：", "At work:")
    }

    pub fn all_quiet(&self) -> String {
        self.pick("没有在等你的，也没有在做的。", "Nothing waits for you, and nobody is at work.")
    }

    pub fn quota_low(&self) -> String {
        self.pick("—— 推送额度快用完了，回「.」可续上", "— pushes almost used up; send \".\" to continue")
    }

    pub fn held(&self, n: usize) -> String {
        if self.zh { format!("📬 暂存的 {n} 条消息") } else { format!("📬 {n} held message(s)") }
    }

    pub fn nothing_held(&self) -> String {
        self.pick("没有暂存的消息。", "Nothing held back.")
    }

    pub fn image(&self, alt: &str) -> String {
        if self.zh { format!("[图片: {alt}]") } else { format!("[image: {alt}]") }
    }

    pub fn file(&self, name: &str) -> String {
        if self.zh { format!("[附件: {name}]") } else { format!("[file: {name}]") }
    }

    pub fn code_lines(&self, n: usize) -> String {
        if self.zh {
            format!("…（共 {n} 行代码，电脑上看完整内容）")
        } else {
            format!("… ({n} lines; see the full text on the computer)")
        }
    }

    pub fn cut(&self) -> String {
        self.pick("…（内容较长，电脑上看全文）", "… (long; see the full text on the computer)")
    }

    pub fn help(&self, channel: &str) -> String {
        if self.zh {
            format!(
                "/list 列出项目（也有远程接入的电脑上的项目，编号像 2.3）\n/编号 切到这个项目（顺带接入{channel}），/编号 内容 直接发过去\n/unbind 让当前项目离开{channel}\n/status 当前项目在做什么\n. 补发暂存的消息\n不带 / 的话发给当前项目的负责人。"
            )
        } else {
            format!(
                "/list projects (also those on paired computers, numbered like 2.3)\n/N switch to project N (and put it on {channel}); /N text sends there\n/unbind take the current project off {channel}\n/status what the current project is doing\n. send what was held back\nAnything else goes to the current project's lead."
            )
        }
    }

    /// All of the help where Headquarters passes on what the boss writes.
    pub fn help_headquarters(&self, channel: &str) -> String {
        if self.zh {
            format!(
                "直接打字：发给当前项目的主线，由那里的负责人转给对的 thread。\n引用一条消息：直接回到它那边。\n只有一个问题在等你时，回 A 或「好」就是回答它。\n+ 内容 新开一个 thread\n? 等你的和在做的\n/list 列出项目，/编号 换项目，/unbind 让项目离开{channel}\n. 补发暂存的消息"
            )
        } else {
            format!(
                "Just write: it goes to the current project's main thread, and the lead there passes it to the right thread.\nQuote a message: your answer goes straight to where it is from.\nWhile only one question waits for you, A or yes answers it.\n+ text begins a new thread\n? what waits for you and what is at work\n/list projects, /N changes to one, /unbind takes it off {channel}\n. send what was held back"
            )
        }
    }

    /// What is different in a project that has begun a thread.
    pub fn help_threads(&self) -> String {
        self.pick(
            "这个项目分了 thread：引用一条消息就回到它那边；直接打字接着上一个说；+ 内容 新开一个；? 看等你的和在做的。",
            "This project has threads: quote a message to answer where it is from; plain text goes on with the last one; + text begins a new one; ? shows what waits for you and what is at work.",
        )
    }

    /// How a project gets its first thread.
    pub fn help_begin(&self) -> String {
        self.pick(
            "+ 内容 新开一个 thread，另说一件事，和现在的对话分开。",
            "+ text begins a new thread: another matter, apart from this conversation.",
        )
    }

    pub fn list_head(&self) -> String {
        self.pick("项目（/编号 切换）：", "Projects (/N to switch):")
    }

    pub fn working(&self, n: usize) -> String {
        if self.zh { format!("{n} 人工作中") } else { format!("{n} working") }
    }

    pub fn idle(&self) -> String {
        self.pick("空闲", "idle")
    }

    pub fn waiting(&self, n: usize) -> String {
        if self.zh { format!("{n} 待决定") } else { format!("{n} to decide") }
    }

    pub fn on_this(&self, channel: &str) -> String {
        if self.zh { format!("[已接入{channel}]") } else { format!("[on {channel}]") }
    }

    pub fn on_other(&self, channel: &str) -> String {
        if self.zh { format!("[在{channel}]") } else { format!("[on {channel}]") }
    }

    pub fn current(&self) -> String {
        self.pick("← 当前", "← current")
    }

    pub fn no_groups(&self) -> String {
        self.pick(
            "还没有项目，先在电脑上的 Quattro 里建一个。",
            "No projects yet: create one in Quattro on the computer.",
        )
    }

    pub fn switched(&self, group: &str) -> String {
        if self.zh { format!("已切到 {group}") } else { format!("Now in {group}") }
    }

    pub fn unbound(&self, group: &str, channel: &str) -> String {
        if self.zh { format!("{group} 已离开{channel}") } else { format!("{group} is off {channel}") }
    }

    /// A paired computer that cannot be reached now.
    pub fn offline(&self, computer: &str) -> String {
        if self.zh { format!("{computer}：现在连不上") } else { format!("{computer}: not reachable now") }
    }

    /// A paired computer on a version whose lead cannot push back here.
    pub fn outdated(&self, computer: &str) -> String {
        if self.zh {
            format!("{computer} 需要更新到新版，那边的回复才能推回微信")
        } else {
            format!("{computer} needs the new version before its replies can come back here")
        }
    }

    pub fn not_delivered(&self, group: &str, why: &str) -> String {
        if self.zh { format!("没有送到 {group}：{why}") } else { format!("Not delivered to {group}: {why}") }
    }

    pub fn no_such_group(&self, key: &str) -> String {
        if self.zh { format!("没有「{key}」这个项目。") } else { format!("No project \"{key}\".") }
    }

    pub fn no_current(&self) -> String {
        self.pick(
            "还没选项目：发 /list 看看有哪些，/编号 选一个，10 分钟内选好，刚才的消息会补发过去。",
            "No project chosen: /list shows them, /N picks one; pick within 10 minutes and your messages go there.",
        )
    }

    /// Messages written with no project chosen, held too long to be sent now.
    pub fn stash_expired(&self, previews: &[String], minutes: u64) -> String {
        let n = previews.len();
        if self.zh {
            let list: Vec<String> = previews.iter().map(|p| format!("「{p}」")).collect();
            format!("没选项目时发的 {n} 条消息等了超过 {minutes} 分钟，没有发出，需要的话请重发：{}", list.join(" "))
        } else {
            let list: Vec<String> = previews.iter().map(|p| format!("“{p}”")).collect();
            let what = if n == 1 { "1 message".to_string() } else { format!("{n} messages") };
            format!(
                "{what} written with no project chosen waited over {minutes} minutes and not sent; resend if needed: {}",
                list.join(" ")
            )
        }
    }

    pub fn media_only(&self) -> String {
        self.pick("[图片或文件]", "[image or file]")
    }

    pub fn voice_without_text(&self) -> String {
        self.pick(
            "这条语音没有转出文字，打字发给我吧。",
            "That voice message came without a transcript; please type it.",
        )
    }

    /// Files of a push that did not go with it (too many, too large, or no pushes left).
    pub fn files_not_sent(&self, n: usize) -> String {
        match (self.zh, n) {
            (true, n) => format!("另有 {n} 个文件没有发到这里，请在 Quattro 应用里查看。"),
            (false, 1) => "1 more file was not sent here; see it in the Quattro app.".into(),
            (false, n) => format!("{n} more files were not sent here; see them in the Quattro app."),
        }
    }

    /// Files whose message arrived without them.
    pub fn files_failed(&self, names: &[String]) -> String {
        if self.zh {
            format!("没能发到这里的文件：{}。请在 Quattro 应用里查看。", names.join("、"))
        } else {
            format!("Could not be sent here: {}. See it in the Quattro app.", names.join(", "))
        }
    }

    pub fn attach_failed(&self, err: &str) -> String {
        if self.zh { format!("附件没能保存：{err}") } else { format!("Couldn't keep the attachment: {err}") }
    }

    pub fn status_working(&self) -> String {
        self.pick("工作中：", "Working: ")
    }

    pub fn status_quiet(&self) -> String {
        self.pick("大家都空闲。", "Everyone is idle.")
    }

    pub fn status_waiting(&self) -> String {
        self.pick("待你决定：", "Waiting on you: ")
    }

    pub fn pushes(&self, used: i64, budget: i64, hours: i64) -> String {
        if self.zh {
            format!("推送：已用 {used}/{budget}，窗口还剩约 {hours} 小时")
        } else {
            format!("Pushes: {used}/{budget} used, window open ~{hours} h more")
        }
    }
}

static FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```[^\n]*\n(.*?)```").expect("fence"));
static IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[([^\]]*)\]\(([^)]*)\)").expect("image"));
static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[([^\]]+)\]\(([^)]*)\)").expect("link"));
static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^\s{0,3}#{1,6}\s+").expect("heading"));
static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\*\*|__|`").expect("emphasis"));
static RULE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\|?\s*:?-{3,}").expect("rule"));
static CARD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"#card-(\d+)").expect("card"));

/// Markdown as plain text for a channel that shows text as is: short code kept indented, long
/// code cut, tables as lines, links with their address, files and images by name; capped.
pub fn plain(md: &str, w: Words) -> String {
    let text = FENCE.replace_all(md, |c: &regex::Captures| {
        let lines: Vec<&str> = c[1].lines().collect();
        let shown = if lines.len() > 8 { &lines[..4] } else { &lines[..] };
        let mut out: Vec<String> = shown.iter().map(|l| format!("│ {l}")).collect();
        if lines.len() > 8 {
            out.push(w.code_lines(lines.len()));
        }
        out.join("\n")
    });
    let text = IMAGE.replace_all(&text, |c: &regex::Captures| w.image(if c[1].is_empty() { &c[2] } else { &c[1] }));
    let text = LINK.replace_all(&text, |c: &regex::Captures| {
        let (label, target) = (&c[1], &c[2]);
        if target.starts_with("attachment:") {
            w.file(label)
        } else if target.starts_with("http") && target != label {
            format!("{label} ({target})")
        } else {
            label.to_string()
        }
    });
    let text = HEADING.replace_all(&text, "▍");
    let text = CARD.replace_all(&text, "#$1");
    let mut out = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('|') {
            // a table: its separator row goes, cells become "a · b · c"
            if RULE.is_match(t) {
                continue;
            }
            let cells: Vec<&str> = t.trim_matches('|').split('|').map(str::trim).filter(|c| !c.is_empty()).collect();
            out.push(format!("• {}", cells.join(" · ")));
        } else if line.starts_with("│ ") {
            out.push(line.to_string());
        } else {
            out.push(EMPHASIS.replace_all(line, "").into_owned());
        }
    }
    capped(out.join("\n").trim().to_string(), w)
}

/// Text cut to one push, saying so.
pub fn capped(text: String, w: Words) -> String {
    if text.chars().count() > MAX_PUSH {
        text.chars().take(MAX_PUSH - 40).collect::<String>() + "\n" + &w.cut()
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_reads_as_plain_text() {
        let md = "## 结果\n**登录** 修好了，见 [截图](attachment:2026-shot.png) 和 [文档](https://x.dev/a)。\n\n| 项 | 值 |\n|---|---|\n| 测试 | 18 |\n\n```rs\nfn a() {}\n```\n#card-12";
        let out = plain(md, Words::new("zh-CN"));
        assert_eq!(
            out,
            "▍结果\n登录 修好了，见 [附件: 截图] 和 文档 (https://x.dev/a)。\n\n• 项 · 值\n• 测试 · 18\n\n│ fn a() {}\n#12"
        );
        let long = format!("```\n{}```", "x\n".repeat(20));
        assert!(plain(&long, Words::new("en")).ends_with("… (20 lines; see the full text on the computer)"));
    }
}
