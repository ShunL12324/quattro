// A segmented control: a few values of which one holds, in a sunken track. What switches a page is Tabs.
import { TabList, type TabOption } from "./TabList";

export function Seg<T extends string>({
  fill = false,
  small = false,
  ...list
}: {
  options: TabOption<T>[];
  value: T;
  onChange: (v: T) => void;
  fill?: boolean;
  small?: boolean;
  /** the control's name, when its values alone do not say what they set */
  label?: string;
}) {
  return <TabList {...list} className={`seg ${fill ? "" : "fit"} ${small ? "mini" : ""}`} />;
}
