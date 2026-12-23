// The members and settings pages' parts, with ordinary and with long words.
import { useState } from "react";

import {
  Button,
  Choice,
  Dialog,
  Field,
  forms,
  MemberRow,
  Notice,
  Page,
  Ready,
  Roster,
  Select,
  setTheme,
  SettingGroup,
  SettingRow,
  Settings,
  Switch,
  TextInput,
  Value,
} from "../src/index.ts";

const long = "QuattroNextDesktop_InternationalPreview_2026_12_23";
const engines = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex", disabled: true },
  { value: "agy", label: "Antigravity" },
];

export function MembersSample() {
  const [open, set] = useState(false);
  const [name, setName] = useState("kai");
  const [engine, setEngine] = useState("claude");
  const show = () => set(true);
  const close = () => set(false);
  const post = { n: 112, title: "微信也能看到远程电脑", onOpen: show };
  return (
    <Page
      title="成员"
      tools={
        <Button tone="primary" onClick={show}>
          添加成员
        </Button>
      }
    >
      <Roster>
        {["kai", "mira", "rex", long].map((name, i) => (
          <MemberRow
            key={name}
            face={{ name, form: forms[i], light: i % 2 ? "work" : "rest" }}
            role={i === 3 ? long.repeat(2) : ["后台", "桌面端", "评审"][i]}
            runs={i === 3 ? `Codex · ${long}` : "Claude · opus"}
            missing={i > 1 ? (i === 3 ? long.repeat(2) : "没有安装") : undefined}
            posts={i === 1 ? [post] : i === 3 ? [post, { ...post, n: 113, title: long.repeat(3) }] : []}
            openLabel={`修改 ${name}`}
            onOpen={show}
          />
        ))}
      </Roster>
      {open && (
        <Dialog
          title="修改成员"
          onClose={close}
          onSubmit={close}
          start={<Button onClick={close}>移出项目</Button>}
          actions={
            <>
              <Button onClick={close}>取消</Button>
              <Button tone="primary" onClick={close}>
                保存
              </Button>
            </>
          }
        >
          <Field label="名字" error={/^[a-z]+$/.test(name) ? undefined : "用小写英文字母。"}>
            <TextInput label="名字" value={name} invalid={!/^[a-z]+$/.test(name)} onChange={setName} />
          </Field>
          <Field label="引擎" note="Codex：没有安装">
            <Choice label="引擎" value={engine} options={engines} onChange={setEngine} />
          </Field>
          <Field label="模型">
            <Select label="模型" value={long} options={[{ value: long, label: long.repeat(2) }]} onChange={() => {}} />
          </Field>
          <Notice tone="error">没连上后台，请再试一次。</Notice>
        </Dialog>
      )}
    </Page>
  );
}

export function SettingsSample() {
  const [theme, choose] = useState<"system" | "light" | "dark">("system");
  const [on, turn] = useState(true);
  return (
    <Page title="设置">
      <Settings>
        <SettingGroup title="这台电脑">
          <SettingRow label="外观">
            <Choice
              label="外观"
              value={theme}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
              onChange={(v) => {
                choose(v);
                setTheme(v);
              }}
            />
          </SettingRow>
          <SettingRow label="通知" note="帖子等你、停下或做完时提醒">
            <Switch label="通知" checked={on} onChange={turn} />
          </SettingRow>
        </SettingGroup>
        <SettingGroup title="引擎">
          <SettingRow label="Claude">
            <Ready ok>可用</Ready>
          </SettingRow>
          <SettingRow label="Codex">
            <Ready ok={false}>没有安装</Ready>
          </SettingRow>
          <SettingRow label={long}>
            <Ready ok={false}>{long.repeat(2)}</Ready>
          </SettingRow>
          <SettingRow label="版本">
            <Value>0.4.2</Value>
          </SettingRow>
        </SettingGroup>
      </Settings>
    </Page>
  );
}
