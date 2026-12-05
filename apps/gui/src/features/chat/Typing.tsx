// "XXX 正在输入" above the composer.

import { Avatar } from "../../design";
export function Typing({ names, forms }: { names: string[]; forms: Record<string, string> }) {
  if (!names.length) return null;
  return (
    <div className="typing">
      <span className="typing-avs">
        {names.map((n) => (
          <Avatar key={n} form={forms[n]} size="sm" typing />
        ))}
      </span>
      <span className="typing-txt">
        <b>{names.join("、")}</b> 正在输入
      </span>
      <span className="q4">
        <i />
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
