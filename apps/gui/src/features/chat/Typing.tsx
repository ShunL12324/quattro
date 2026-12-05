// Who is working right now, on what, and for how long ("lead · 读 app.js · 1 分 20 秒"), above the composer.
import { useEffect, useState } from "react";

import { Avatar } from "../../design";
import type { Member, Message } from "../../lib/api";
import { activityLabel, elapsedLabel } from "../../lib/format";

// when each member was first seen working (kept across remounts of this row)
const since = new Map<number, number>();
// when each member's current step was first seen
const stepAt = new Map<number, { activity: string; at: number }>();

export function Typing({
  members,
  forms,
  messages,
}: {
  members: Member[];
  forms: Record<string, string>;
  messages: Message[];
}) {
  const [now, setNow] = useState(() => Date.now());
  const ids = members.map((m) => m.id).join(",");
  const steps = members.map((m) => `${m.id}:${m.activity}`).join("\n");
  useEffect(() => {
    const at = Date.now();
    const live = new Set(ids ? ids.split(",").map(Number) : []);
    for (const id of live) if (!since.has(id)) since.set(id, at);
    for (const id of [...since.keys()]) if (!live.has(id)) since.delete(id);
    for (const id of [...stepAt.keys()]) if (!live.has(id)) stepAt.delete(id);
    if (!live.size) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ids]);
  useEffect(() => {
    for (const line of steps ? steps.split("\n") : []) {
      const i = line.indexOf(":");
      const id = Number(line.slice(0, i));
      const activity = line.slice(i + 1);
      if (stepAt.get(id)?.activity !== activity) stepAt.set(id, { activity, at: Date.now() });
    }
  }, [steps]);
  if (!members.length) return null;
  // the message is out but the turn has not ended yet: finishing, not sending
  const label = (m: Member) => {
    const l = activityLabel(m.activity);
    if (l !== "在发消息") return l;
    const step = stepAt.get(m.id)?.at ?? now;
    for (let i = messages.length - 1; i >= 0; i--)
      if (messages[i].sender === m.name) return Date.parse(messages[i].created_at) >= step - 2000 ? "在收尾" : l;
    return l;
  };
  const one = members.length === 1 ? members[0] : null;
  const started = Math.min(...members.map((m) => since.get(m.id) ?? now));
  return (
    <div className="typing">
      <span className="typing-avs">
        {members.slice(0, 4).map((m) => (
          <Avatar key={m.name} form={forms[m.name]} size="sm" typing />
        ))}
      </span>
      {one ? (
        <span className="typing-txt" title={one.activity || undefined}>
          <b>{one.name}</b>
          {/* keyed by the step, so each new step fades in */}
          <span key={one.activity} className="typing-act">
            {label(one)}
          </span>
        </span>
      ) : (
        <span className="typing-txt" title={members.map((m) => `${m.name}：${label(m)}`).join("\n")}>
          <b>
            {members
              .slice(0, 3)
              .map((m) => m.name)
              .join("、")}
          </b>
          {members.length > 3 ? ` 等 ${members.length} 人` : ""} 在工作
        </span>
      )}
      <span className="typing-time">{elapsedLabel(Math.max(0, now - started))}</span>
      <span className="q4">
        <i />
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
