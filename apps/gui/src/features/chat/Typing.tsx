// Who is working right now, and on what ("lead · 读 app.js"), above the composer.
import { Avatar } from "../../design";
import type { Member } from "../../lib/api";
import { activityLabel } from "../../lib/format";

export function Typing({ members, forms }: { members: Member[]; forms: Record<string, string> }) {
  if (!members.length) return null;
  const one = members.length === 1 ? members[0] : null;
  return (
    <div className="typing">
      <span className="typing-avs">
        {members.slice(0, 4).map((m) => (
          <Avatar key={m.name} form={forms[m.name]} size="sm" typing />
        ))}
      </span>
      {one ? (
        <span className="typing-txt">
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
      <span className="q4">
        <i />
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
