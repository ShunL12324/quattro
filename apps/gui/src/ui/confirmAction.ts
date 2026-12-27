// In-app confirmation: `confirmAction` asks the mounted ConfirmHost and resolves true when confirmed.
import type { ReactNode } from "react";

export interface ConfirmRequest {
  title: string;
  body?: ReactNode;
  action: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

let host: ((r: ConfirmRequest) => void) | null = null;
/** Called by ConfirmHost on mount (null on unmount). */
export const setConfirmHost = (h: typeof host) => {
  host = h;
};

export const confirmAction = (req: Omit<ConfirmRequest, "resolve">) =>
  new Promise<boolean>((resolve) => {
    if (host) host({ ...req, resolve });
    else resolve(false);
  });
