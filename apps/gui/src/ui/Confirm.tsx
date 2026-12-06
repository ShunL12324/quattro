// In-app confirmation (instead of the browser's native confirm()).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type ConfirmRequest, setConfirmHost } from "./confirmAction";
import { Dialog } from "./Dialog";
// In-app confirmation (instead of the browser's native confirm()). `ConfirmHost` is
// mounted once in App; `confirmAction` resolves true when the action is confirmed.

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
      width={420}
      onClose={() => done(false)}
      foot={
        <>
          <button className="btn btn--ghost" onClick={() => done(false)}>
            {t("action.cancel")}
          </button>
          <button className={`btn ${req.danger ? "btn--danger" : "btn--primary"}`} autoFocus onClick={() => done(true)}>
            {req.action}
          </button>
        </>
      }
    >
      {req.body && <p className="confirm-body">{req.body}</p>}
    </Dialog>
  );
}
