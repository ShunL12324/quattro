// A row of tabs that switch the page under them: words, and a line that slides under the chosen one.
import { TabList } from "./TabList";

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  /** the row's name: what its tabs switch */
  label: string;
}) {
  return (
    <TabList
      className="tabs"
      label={label}
      value={value}
      onChange={onChange}
      options={tabs.map((tab) => ({ value: tab.value, label: <TabLabel text={tab.label} /> }))}
    />
  );
}

/** A tab's word, as wide as when it is chosen. */
function TabLabel({ text }: { text: string }) {
  return (
    <span className="tab-label" data-label={text}>
      {text}
    </span>
  );
}
