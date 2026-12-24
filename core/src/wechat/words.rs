//! What the core itself says on the phone, in the boss's language, and Markdown as the plain text WeChat shows.

use std::sync::LazyLock;

use regex::Regex;

/// Longest text of one entry: a message takes several.
const MAX_BODY: usize = 1200;

#[derive(Clone, Copy)]
pub struct Words {
    pub english: bool,
}

impl Words {
    pub fn pick<'a>(&self, zh: &'a str, en: &'a str) -> &'a str {
        if self.english { en } else { zh }
    }

    /// Markdown as plain text: headings marked, tables as lines, long code cut, files by name.
    pub fn plain(&self, markdown: &str) -> String {
        static FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```[^\n]*\n(.*?)```").expect("fence"));
        static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(!?)\[([^\]]*)\]\(([^)]*)\)").expect("link"));
        static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^\s{0,3}#{1,6}\s+").expect("heading"));
        static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\*\*|__|`").expect("emphasis"));
        static RULE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\|?\s*:?-{3,}").expect("rule"));

        let text = FENCE.replace_all(markdown, |c: &regex::Captures| {
            let lines: Vec<&str> = c[1].lines().collect();
            let shown = if lines.len() > 8 { &lines[..4] } else { &lines[..] };
            let mut out: Vec<String> = shown.iter().map(|l| format!("│ {l}")).collect();
            if lines.len() > 8 {
                let n = lines.len();
                out.push(if self.english { format!("… ({n} lines)") } else { format!("…（共 {n} 行）") });
            }
            out.join("\n")
        });
        let text = LINK.replace_all(&text, |c: &regex::Captures| {
            let (label, target) = (&c[2], &c[3]);
            match () {
                () if !c[1].is_empty() => format!("[{}: {label}]", self.pick("图片", "picture")),
                () if target.starts_with("quattro:file/") => format!("[{}: {label}]", self.pick("文件", "file")),
                () if target.starts_with("http") && target != label => format!("{label} ({target})"),
                () => label.to_string(),
            }
        });
        let text = HEADING.replace_all(&text, "▍");
        let mut out = Vec::new();
        for line in text.lines() {
            let cells = line.trim();
            if line.starts_with("│ ") {
                out.push(line.to_string());
            } else if !cells.starts_with('|') {
                out.push(EMPHASIS.replace_all(line, "").into_owned());
            } else if !RULE.is_match(cells) {
                let cells: Vec<&str> = cells.trim_matches('|').split('|').map(str::trim).collect();
                out.push(format!("• {}", EMPHASIS.replace_all(&cells.join(" · "), "")));
            }
        }
        let text = out.join("\n").trim().to_string();
        if text.chars().count() <= MAX_BODY {
            return text;
        }
        let cut: String = text.chars().take(MAX_BODY).collect();
        format!("{cut}…\n{}", self.pick("（全文在电脑上）", "(the rest is on the computer)"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_reads_as_plain_text() {
        let zh = Words { english: false };
        let md = "## 结果\n**登录** 见 ![截图](quattro:file/1) 和 [文档](https://x.dev/a)\n\n| 项 | 值 |\n|---|---|\n| 测试 | 18 |\n\n```rs\nfn a() {}\n```\n[a.txt](quattro:file/2)";
        assert_eq!(
            zh.plain(md),
            "▍结果\n登录 见 [图片: 截图] 和 文档 (https://x.dev/a)\n\n• 项 · 值\n• 测试 · 18\n\n│ fn a() {}\n[文件: a.txt]"
        );
        let en = Words { english: true };
        assert!(en.plain(&format!("```\n{}```", "x\n".repeat(20))).ends_with("… (20 lines)"));
        assert!(en.plain(&"字".repeat(3000)).chars().count() < 1300);
    }
}
