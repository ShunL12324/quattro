// What the glass task map is given and what it tells back. It knows no store and no card: whoever shows it translates.

/**
 * done = finished, running = somebody is at it, waiting = the boss has to answer, failed = it broke off,
 * stuck = somebody reported that it cannot go on, later = not begun.
 */
export type TaskState = "done" | "running" | "waiting" | "failed" | "stuck" | "later";

/** What somebody does just now; it decides how the figure moves. */
export type Doing = "write" | "read" | "run" | "search" | "think" | "ask" | "wait" | "stuck" | "rest";

export interface MapPerson {
  /** Who it is, the same from picture to picture. */
  id: string;
  name: string;
  /** Who they look like (design/figures.ts). */
  figure: string;
  doing: Doing;
}

export interface MapStep {
  text: string;
  /** now = the one being worked on; at most one. */
  state: "done" | "now" | "todo";
}

export interface MapTask {
  id: number;
  title: string;
  state: TaskState;
  /** One short line: who does what, what is asked, or why it failed. Not shown for done and later. */
  statusText?: string;
  /** Who is at it, whoever does something first. */
  people: MapPerson[];
  /** All of them: the map itself leaves out what is far from the current one. */
  steps: MapStep[];
  /** The tasks it needs, finished ones too. Ids the map does not know are left out. */
  after: number[];
}

export interface MapGoal {
  title: string;
  /** How many tasks are finished, and of how many. */
  done: number;
  total: number;
  /** Everything is finished: what came out of it, and when, both ready to read. */
  result?: { sentence: string; when: string };
}

/** Another thread is another map: give it `key={thread}`, or its cards fly in from those of the last one. */
export interface GlassMapProps {
  tasks: MapTask[];
  goal: MapGoal | null;
  /** How many files were changed; no row without a number. */
  files?: number;
  /** Nobody sees the map (panel closed, window in the background): it draws nothing. It notices a hidden page and being
   *  scrolled out of sight by itself. */
  hidden?: boolean;
  /** To the task in the chat. */
  onTask(id: number): void;
  /** To the question of a waiting task in the chat. */
  onAnswer(id: number): void;
  onFiles?(): void;
}
