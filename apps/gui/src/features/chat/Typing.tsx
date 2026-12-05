// Who is working right now, on what, and for how long ("lead · 读 app.js · 1 分 20 秒"), above the composer.
import { useEffect, useState } from "react";

import { Avatar } from "../../design";
import type { Member } from "../../lib/api";
import { activityLabel, elapsedLabel } from "../../lib/format";

// when each member was first seen working (kept across remounts of this row)
const since = new Map<number, number>();

export function Typing({ members, forms }: { members: Member[]; forms: Record<string, string> }) {
  const [now, setNow] = useState(() => Date.now());
  const ids = members.map((m) => m.id).join(",");
  useEffect(() => {
    const at = Date.now();
    const live = new Set(ids ? ids.split(",").map(Number) : []);
    for (const id of live) if (!since.has(id)) since.set(id, at);
    for (const id of [...since.keys()]) if (!live.has(id)) since.delete(id);
    if (!live.size) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ids]);
  if (!members.length) return null;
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
            {activityLabel(one.activity)}
          </span>
        </span>
      ) : (
        <span className="typing-txt">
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
