// Add-member dialog (Silver 40926a7 recruitForm()): live portrait beside the name input, inline
// name validation mirroring daemon's valid_name, role, then engine · model · effort.
import type { KeyboardEvent } from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { figureFor } from "../../design/figures";
import { errorText, groupRef, type Member } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { mainOf } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { Dialog } from "../../ui/Dialog";
import { DialogFoot, Field, Help } from "../../ui/Form";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { FigurePicker } from "./FigurePicker";
import { useDefaultEngine } from "./models";
import { nameProblem, useNames } from "./names";
import { type Setup, SetupFields } from "./setup";

const EMPTY: Member[] = [];

export function Recruit({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const { t } = useTranslation(["members", "common"]);
  const api = useStore((s) => s.api)!;
  // null: untouched, the first free name stands in it
  const [typed, setTyped] = useState<string | null>(null);
  const [jobTitle, setJobTitle] = useState("");
  const [role, setRole] = useState("");
  const members = useStore((s) => s.members[groupId] ?? EMPTY);
  // an older daemon sends members without a title, and would drop one given here
  const titled = members.every((m) => m.title !== undefined);
  const canPickFigure = members.every((m) => m.figure !== undefined);
  const [picked, setPicked] = useState<Setup | null>(null);
  // until the boss picks, the first engine this machine can run
  const defaultEngine = useDefaultEngine();
  const setup = picked ?? { engine: defaultEngine, model: null, effort: null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const takenNames = useMemo(() => new Set(members.map((m) => m.name.toLowerCase())), [members]);
  const { free, more, advice } = useNames(groupId, typed ?? "", takenNames);
  const [turn, setTurn] = useState(0);
  const name = typed ?? free[turn] ?? "";
  const nameOk = !nameProblem(name, takenNames);
  // the face the daemon will give it: the same choice there (store/figures.rs)
  const project = useStore((s) => mainOf(s.groups, groupId));
  const taken = Object.values(useForms(members));
  const [chosen, setChosen] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const face = chosen ?? (name ? figureFor(`${groupRef(project).id}:${name}`, { taken }) : undefined);

  const another = () => {
    setTyped(null);
    setErr("");
    if (turn + 1 < free.length) setTurn(turn + 1);
    else {
      setTurn(0);
      more();
    }
  };

  const add = async () => {
    if (!nameOk || busy) return;
    setBusy(true);
    try {
      const made = await api.recruit(groupId, name, {
        engine: setup.engine,
        model: setup.model ?? undefined,
        effort: setup.effort ?? undefined,
        title: jobTitle.trim(),
        role: role.trim(),
        ...(chosen && { figure: chosen }),
      });
      if (chosen && made.figure !== chosen) actions.fail(t("figure.old"));
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void add();
    }
  };
  const nameErr = name ? nameProblem(name, takenNames) : null;

  return (
    <Dialog
      title={t("recruit.title")}
      name="recruit"
      onClose={onClose}
      foot={
        <DialogFoot
          secondary={{ label: t("common:action.cancel"), onClick: onClose }}
          primary={{ label: t("recruit.add"), onClick: () => void add(), disabled: !nameOk, busy }}
        />
      }
    >
      <RecruitHeading
        face={face}
        name={name}
        nameErr={nameErr}
        err={err}
        advice={advice}
        canPickFigure={canPickFigure}
        choosing={choosing}
        hasFreeNames={free.length > 0}
        onToggleChoosing={() => setChoosing(!choosing)}
        onChangeName={(value) => {
          setTyped(value.toLowerCase());
          setErr("");
        }}
        onAnother={another}
        onKeyDown={onEnter}
      />
      <Unfold open={choosing}>
        <Field label={t("figure.label")}>
          <FigurePicker groupId={groupId} value={face} onChange={setChosen} />
        </Field>
      </Unfold>
      {titled && (
        <Field label={t("recruit.jobTitle")} htmlFor="recruit-title" help={t("recruit.jobTitleHelp")}>
          <input
            id="recruit-title"
            className="input"
            maxLength={24}
            value={jobTitle}
            placeholder={t("recruit.jobTitlePlaceholder")}
            onChange={(e) => {
              setJobTitle(e.target.value);
              setErr("");
            }}
            onKeyDown={onEnter}
          />
        </Field>
      )}
      <Field label={t("recruit.role")} htmlFor="recruit-role">
        <input
          id="recruit-role"
          className="input"
          value={role}
          placeholder={t("recruit.rolePlaceholder")}
          onChange={(e) => {
            setRole(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </Field>
      <SetupFields value={setup} onChange={setPicked} />
    </Dialog>
  );
}

function RecruitHeading({
  face,
  name,
  nameErr,
  err,
  advice,
  canPickFigure,
  choosing,
  hasFreeNames,
  onToggleChoosing,
  onChangeName,
  onAnother,
  onKeyDown,
}: {
  face?: string;
  name: string;
  nameErr: string | null;
  err: string;
  advice?: string | null;
  canPickFigure: boolean;
  choosing: boolean;
  hasFreeNames: boolean;
  onToggleChoosing: () => void;
  onChangeName: (value: string) => void;
  onAnother: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const { t } = useTranslation("members");
  return (
    <div className="recruit-heading">
      <div className="recruit-portrait">
        {canPickFigure ? (
          <button
            type="button"
            className="recruit-figure"
            aria-expanded={choosing}
            aria-label={t("figure.choose")}
            {...tip(t("figure.choose"))}
            onClick={onToggleChoosing}
          >
            <Avatar form={face} size="xl" />
            <Icon name="edit" size="inline" />
          </button>
        ) : (
          <Avatar form={face} size="xl" />
        )}
      </div>
      <div className="recruit-name-field">
        <label className="lbl" htmlFor="recruit-name">
          {t("recruit.name")}
          <Help label={t("recruit.name")} text={t("recruit.nameHelp")} />
        </label>
        <div className="input-wrap">
          <input
            id="recruit-name"
            maxLength={24}
            value={name}
            aria-invalid={nameErr ? true : undefined}
            placeholder={t("recruit.namePlaceholder")}
            onChange={(e) => onChangeName(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {hasFreeNames && (
            <button
              type="button"
              className="tool"
              aria-label={t("recruit.anotherName")}
              {...tip(t("recruit.anotherName"))}
              onClick={onAnother}
            >
              <Icon name="retry" size="control" />
            </button>
          )}
        </div>
        {!nameErr && !err && advice && <span className="help">{advice}</span>}
        {(nameErr || err) && (
          <span className="help error" role="alert">
            {nameErr ?? err}
          </span>
        )}
      </div>
    </div>
  );
}
