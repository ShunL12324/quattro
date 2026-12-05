# UX review — round {{round}}

You are one of the product's reviewers ({{name}}). Ten first-time users tried Quattro; their
merged experience report is `ux/rounds/{{round}}/report.md` (the raw reports are next to it,
`t01.md` … `t10.md`). Decide, for every entry in the report, what the product should do.

You may read the code (apps/gui, crates/quattro) and run the app to check a finding, but do not
change any file other than your review.

Product rules the boss has already set are not up for debate — among them:
group chat with @mentions; the lead triages; members escalate to the lead; `@boss` is a mention,
a decision for the boss is `quattro ask`; quiet by default; neutral greys, amber only for
"needs the boss"; every interactive icon animates; flat, soft, rounded, refined.

Write `ux/rounds/{{round}}/review-{{name}}.md`, one block per report entry, in Chinese:

```
## <entry id> <entry title>
结论: 做 | 不做 | 以后
理由: why (product sense, how many users hit it, cost)
改法: for 做 — the smallest change that fixes it (where, what)
```

Then a short list of anything important the users missed that you noticed while checking.
When done, report the file path.
