// Messages between groups (a lead writing to another group's lead, also on another computer): the
// sender `lead@<group>` shown as that group's lead, "from <group> · <computer>" on what arrived, and
// "→ <group>, <group>@<computer>" with each target's state on the sender's own copy. A group named
// there opens with a click when this app shows it.
import { useTranslation } from "react-i18next";

import { GroupMark, Icon } from "../../design";
import type { Message, RelayState } from "../../lib/api";
import { findGroup, slug } from "../../lib/relay";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";

/** A group name that opens the group when this app shows it. */
function GroupLink({
  from,
  name,
  computer,
  children,
}: {
  from: number;
  name: string;
  computer: string | null;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("chat");
  const target = useStore((s) => findGroup(s, from, name, computer)?.id);
  if (target === undefined) return <span className="relay-name">{children}</span>;
  return (
    <button
      type="button"
      className="relay-name relay-name--link"
      {...tip(t("relay.open"))}
      onClick={() => void actions.open(target)}
    >
      {children}
    </button>
  );
}

/** Where a message from another group came from: that group's mark with a link badge, its name in the
 *  tip; a click opens the group when this app shows it. */
export function RelayAvatar({ from, groupId }: { from: { group: string; computer: string | null }; groupId: number }) {
  const { t } = useTranslation("chat");
  const target = useStore((s) => findGroup(s, groupId, from.group, from.computer)?.id);
  const where = from.computer ? `${from.group} · ${from.computer}` : from.group;
  return (
    <button
      type="button"
      className="relay-origin"
      aria-label={t("relay.openNamed", { group: where })}
      disabled={target === undefined}
      onClick={() => target !== undefined && void actions.open(target)}
      {...tip(t("relay.fromNamed", { group: where }))}
    >
      <GroupMark id={target ?? `${from.computer ?? ""}:${from.group}`} />
      <span className="relay-badge">
        <Icon name="link" size="inline" />
      </span>
    </button>
  );
}

/** "from <group> · <computer>" on a message another group's lead sent here. */
export function RelayFrom({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation("chat");
  const from = m.meta?.from;
  if (!from) return null;
  return (
    <span className="relay-tag">
      <Icon name="link" size="inline" />
      {t("relay.from")}
      <GroupLink from={groupId} name={from.group} computer={from.computer}>
        {from.computer ? `${from.group} · ${from.computer}` : from.group}
      </GroupLink>
    </span>
  );
}

const STATE_ICON: Record<RelayState, "check" | "clock" | "error"> = {
  delivered: "check",
  sent: "check",
  held: "clock",
  failed: "error",
};

/** "→ targets" on the sender's copy of a message to other groups, each with how far it got. */
export function RelayTo({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation("chat");
  const hosts = useStore((s) => s.hosts);
  const to = m.meta?.to;
  if (!to?.length) return null;
  return (
    <div className="relay-to">
      <Icon name="arrow-right" size="inline" />
      {to.map((x, i) => {
        const [name, where] = x.address.split("@") as [string, string | undefined];
        // a computer by its own name when this app knows it (the address carries only its slug)
        const pc = where && (hosts.find((h) => slug(h.name) === where)?.name ?? where);
        const why =
          x.state === "held"
            ? t("relay.held", { computer: pc ?? "" })
            : x.state === "failed"
              ? t("relay.failed", { error: x.error ?? "" })
              : t(`relay.${x.state}`);
        return (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- fixed list of relay targets recorded once when the message was sent; duplicate addresses are possible
          <span key={i} className={`relay-target relay-target--${x.state}`} {...tip(why)}>
            <GroupLink from={groupId} name={name} computer={where ?? null}>
              {pc ? `${name}@${pc}` : name}
            </GroupLink>
            <Icon name={STATE_ICON[x.state]} size="inline" />
            {x.state !== "delivered" && x.state !== "sent" && <span className="relay-why">{why}</span>}
            {i < to.length - 1 && <span className="relay-sep">,</span>}
          </span>
        );
      })}
    </div>
  );
}
