// In-app confirmation (instead of the browser's native confirm()). `ConfirmHost` is
// mounted once in App; `confirmAction` resolves true when the action is confirmed.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { type ConfirmRequest, setConfirmHost } from "./confirmAction";
import { Dialog } from "./Dialog";

export function ConfirmHost() {
  const { t } = useTranslation();
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  useEffect(() => {
    setConfirmHost(setReq);
    return () => {
      setConfirmHost(null);
    };
  }, []);
  if (!req) return null;
  const done = (ok: boolean) => {
    req.resolve(ok);
    setReq(null);
  };
  return (
    <Dialog
      title={req.title}
      lead={
        req.danger ? (
          <span className="danger-sign center" aria-hidden="true">
            <Icon name="warning" size={20} />
          </span>
        ) : undefined
      }
      width={420}
      name="confirm"
      onClose={() => done(false)}
      foot={
        <>
          <button
            type="button"
            className="btn ghost"
            data-autofocus={req.danger ? "" : undefined}
            onClick={() => done(false)}
          >
            {t("action.cancel")}
          </button>
          <button
            type="button"
            className={`btn ${req.danger ? "danger" : "primary"}`}
            data-autofocus={req.danger ? undefined : ""}
            onClick={() => done(true)}
          >
            {req.action}
          </button>
        </>
      }
    >
      {Boolean(req.body) && <p className="confirm-body">{req.body}</p>}
    </Dialog>
  );
}
