// The standing members of a project: who they are, what runs them, where they work now; and the dialog in
// which one is added, changed or let go.
import type { Engine, EngineInfo, Id, Member } from "@quattro/contract";
import { Button, Choice, Dialog, Empty, Field, MemberRow, Notice, Page, Roster, Select, TextInput } from "@quattro/kit";
import { useCallback, useMemo, useState } from "react";

import { RefusedError } from "../connection.ts";
import {
  memberFace,
  openMembers,
  openPost,
  useActions,
  useEngines,
  useProjectMembers,
  useText,
  useWorkingPosts,
} from "../hooks.tsx";
import { ENGINE_NAMES, engineInfo, ENGINES, isName, modelOptions, runsOn, standing } from "./members.ts";
import { unusableWhy } from "./trouble.ts";

function MemberDialog(p: {
  projectId: Id;
  /** `null`: a new one. */
  member: Member | null;
  engines: readonly EngineInfo[] | null;
  onClose: () => void;
}) {
  const { member, engines, onClose } = p;
  const t = useText();
  const actions = useActions();
  const [name, setName] = useState(member?.name ?? "");
  const [role, setRole] = useState(member?.role ?? "");
  const [engine, setEngine] = useState<Engine>(member?.engine ?? "claude");
  const [model, setModel] = useState(member?.model ?? null);
  const [nameError, setNameError] = useState<string>();
  const [roleError, setRoleError] = useState<string>();
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);

  const missing = ENGINES.flatMap((e) => {
    const why = engineInfo(engines, e)?.missing;
    return why ? [t.members.engineMissing(ENGINE_NAMES[e], unusableWhy(why, t.settings.unusable).what)] : [];
  });

  const send = async (act: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await act();
      onClose();
    } catch (e) {
      setBusy(false);
      if (!(e instanceof RefusedError)) setError(t.unreachable);
      else if (e.code === "conflict" && !leaving) setNameError(t.members.nameTaken);
      else setError(t.refusal[e.code]);
    }
  };

  const save = () => {
    const wanted = name.trim().toLowerCase();
    const badName = isName(wanted) ? undefined : t.members.nameRule;
    const badRole = role.trim() ? undefined : t.members.roleNeeded;
    setNameError(badName);
    setRoleError(badRole);
    if (badName || badRole) return;
    void send(() =>
      actions.saveMember({
        project: p.projectId,
        member: member?.id ?? null,
        name: wanted,
        role: role.trim(),
        engine,
        model,
      }),
    );
  };

  if (leaving && member) {
    const leave = () => void send(() => actions.leaveMember(member.id));
    return (
      <Dialog
        key="leave"
        title={t.members.leaveTitle(member.name)}
        onClose={() => setLeaving(false)}
        onSubmit={leave}
        actions={
          <>
            <Button onClick={() => setLeaving(false)}>{t.members.cancel}</Button>
            <Button tone="primary" disabled={busy} onClick={leave}>
              {t.members.leave}
            </Button>
          </>
        }
      >
        <Notice>{t.members.leaveNote}</Notice>
        {error && <Notice tone="error">{error}</Notice>}
      </Dialog>
    );
  }

  return (
    <Dialog
      key="edit"
      title={member?.name ?? t.members.add}
      onClose={onClose}
      onSubmit={save}
      start={member && <Button onClick={() => setLeaving(true)}>{t.members.leave}</Button>}
      actions={
        <>
          <Button onClick={onClose}>{t.members.cancel}</Button>
          <Button tone="primary" disabled={busy} onClick={save}>
            {member ? t.members.save : t.members.add}
          </Button>
        </>
      }
    >
      <Field label={t.members.name} error={nameError}>
        <TextInput
          label={t.members.name}
          value={name}
          placeholder={t.members.namePlaceholder}
          invalid={!!nameError}
          autoFocus={!member}
          onChange={(v) => {
            setName(v);
            setNameError(undefined);
          }}
        />
      </Field>
      <Field label={t.members.role} error={roleError}>
        <TextInput
          label={t.members.role}
          value={role}
          placeholder={t.members.rolePlaceholder}
          invalid={!!roleError}
          onChange={(v) => {
            setRole(v);
            setRoleError(undefined);
          }}
        />
      </Field>
      <Field label={t.members.engine} note={missing.length ? missing.join(t.members.listSeparator) : undefined}>
        <Choice
          label={t.members.engine}
          value={engine}
          options={ENGINES.map((e) => ({
            value: e,
            label: ENGINE_NAMES[e],
            disabled: e !== engine && !!engineInfo(engines, e)?.missing,
          }))}
          onChange={(e) => {
            setEngine(e);
            setModel(e === member?.engine ? member.model : null);
          }}
        />
      </Field>
      <Field label={t.members.model}>
        <Select
          label={t.members.model}
          value={model ?? ""}
          options={modelOptions(engineInfo(engines, engine), model, t.members.defaultModel)}
          onChange={(v) => setModel(v || null)}
        />
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function Members({ projectId, memberId }: { projectId: Id; memberId: Id | null }) {
  const t = useText();
  const all = useProjectMembers(projectId);
  const members = useMemo(() => standing(all), [all]);
  const working = useWorkingPosts(projectId);
  const engines = useEngines();
  const [adding, setAdding] = useState(false);
  const edited = memberId === null ? undefined : members.find((m) => m.id === memberId);

  const close = useCallback(() => {
    setAdding(false);
    if (memberId !== null) openMembers(projectId, null, { replace: true });
  }, [memberId, projectId]);

  const add = (
    <Button tone="primary" onClick={() => setAdding(true)}>
      {t.members.add}
    </Button>
  );

  return (
    <Page title={t.members.title} tools={members.length > 0 && add}>
      {members.length === 0 ? (
        <Empty action={add}>{t.members.empty}</Empty>
      ) : (
        <Roster>
          {members.map((m) => {
            const posts = working.get(m.id) ?? [];
            const missing = engineInfo(engines, m.engine)?.missing;
            return (
              <MemberRow
                key={m.id}
                face={memberFace(m, posts.length ? "work" : "rest")}
                role={m.role ?? ""}
                runs={runsOn(m)}
                missing={missing ? unusableWhy(missing, t.settings.unusable).what : undefined}
                posts={posts.map((post) => ({
                  n: post.n,
                  title: post.title,
                  onOpen: () => openPost(projectId, post.n),
                }))}
                openLabel={t.members.change(m.name)}
                onOpen={() => openMembers(projectId, m.id)}
              />
            );
          })}
        </Roster>
      )}
      {(adding || edited) && (
        <MemberDialog
          key={edited?.id ?? "new"}
          projectId={projectId}
          member={edited ?? null}
          engines={engines}
          onClose={close}
        />
      )}
    </Page>
  );
}
