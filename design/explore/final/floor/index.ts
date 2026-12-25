// The floor of the app, with the figures inside the page: this page is one file.
import people from "@design/people/live/figures.bin?inline";

import { type Calls, mountFloor as mount } from "../../../../apps/gui/src/features/office/band/floor";

export * from "../../../../apps/gui/src/features/office/band/floor";
export const mountFloor = (host: HTMLElement, calls: Calls) => mount(host, { people, ...calls });
