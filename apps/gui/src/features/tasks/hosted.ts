import { createContext } from "react";

import { type Card } from "../../lib/api";

/** The unfolded subtask that has no row of its own in the list (a finished one, or one of a task not begun): it stands
 *  under its parent for as long as it is unfolded. */
export const HostedContext = createContext<Card | null>(null);
