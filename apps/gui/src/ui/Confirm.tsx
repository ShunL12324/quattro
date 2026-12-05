// In-app confirmation (instead of the browser's native confirm()).
import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "./Dialog";

// In-app confirmation (instead of the browser's native confirm()). `ConfirmHost` is
// mounted once in App; `confirmAction` resolves true when the action is confirmed.
interface ConfirmRequest { title: string; body?: ReactNode; action: string; danger?: boolean; resolve: (ok: boolean) => void }

let openConfirm: ((r: ConfirmRequest) => void) | null = null;

export const confirmAction = (req: Omit<ConfirmRequest, "resolve">) =>
  new Promise<boolean>((resolve) => (openConfirm ? openConfirm({ ...req, resolve }) : resolve(false)));

export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  useEffect(() => {
    openConfirm = setReq;
    return () => { openConfirm = null; };
  }, []);
  if (!req) return null;
  const done = (ok: boolean) => { req.resolve(ok); setReq(null); };
  return (
    <Dialog title={req.title} width={420} onClose={() => done(false)}
      foot={<><button className="btn btn--ghost" onClick={() => done(false)}>取消</button>
        <button className={`btn ${req.danger ? "btn--danger" : "btn--primary"}`} autoFocus onClick={() => done(true)}>{req.action}</button></>}>
      {req.body && <p className="confirm-body">{req.body}</p>}
    </Dialog>
  );
}
