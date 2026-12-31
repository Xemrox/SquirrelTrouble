// Work for a fixed moment: a saved task runs a named handler at its tick. scripts/runtime.ts lists the handlers.
//
// A task only says which record it belongs to. The record stays the single truth, and remembers the id of its task, so that
// the task can be cancelled. When the record is gone, the handler does nothing.
//
// A save cannot hold a function, so it holds the name of the handler. A new name for a task needs a migration.
// docs/adr/0001-own-event-binding.md has the reasons.

import type { uint32 } from "factorio:runtime";
import { ensure, type DelayedTask, type StorageBeforeEnsure, type TaskData, type TaskName } from "./storage";
import * as due_queue from "./util/due_queue";

/** What `on_due` creates. */
export interface TaskHandler {
  readonly name: TaskName;
  /** Written as a method, so that it accepts a handler for the data of a certain task. */
  run(this: void, data: TaskData[TaskName], tick: uint32): void;
}

/** The handler gets the data of the task, and the tick in which it runs. */
export function on_due<Name extends TaskName>(
  name: Name,
  run: (this: void, data: TaskData[Name], tick: uint32) => void,
): TaskHandler {
  return { name, run };
}

let handlers = new LuaMap<string, TaskHandler>();

/** Replaces all handlers. It runs whenever the code loads, and never depends on the state of the game. */
export function bind(new_handlers: readonly TaskHandler[]): void {
  const by_name = new LuaMap<string, TaskHandler>();
  for (const handler of new_handlers) {
    if (by_name.has(handler.name)) error(`Two handlers for the delayed task ${handler.name}`);
    by_name.set(handler.name, handler);
  }
  handlers = by_name;
}

/** Creates a task for a later tick, and returns its id. */
export function run_at<Name extends TaskName>(tick: uint32, name: Name, data: TaskData[Name]): uint32 {
  if (tick <= game.tick || tick % 1 !== 0) {
    error(`The delayed task ${name} needs a whole tick after ${game.tick}, not ${tick}`);
  }
  const stored: StorageBeforeEnsure = storage;
  if (!stored.delayed_tasks) ensure();

  const id = storage.next_delayed_task_id;
  storage.next_delayed_task_id = id + 1;
  const task: DelayedTask = { name, data };
  storage.delayed_tasks.set(id, task);
  due_queue.add(storage.delayed_task_queue, { tick, id });
  return id;
}

/** Creates a task that runs after this many ticks, and returns its id. */
export function run_after<Name extends TaskName>(delay: uint32, name: Name, data: TaskData[Name]): uint32 {
  return run_at(game.tick + delay, name, data);
}

/** For work that can be overdue already, such as that of an old save: the tick itself, or the next one that a task can have. */
export function not_too_early(tick: uint32): uint32 {
  return math.max(tick, game.tick + 1);
}

/** Does nothing when the task has run already. */
export function cancel(id: uint32): void {
  const stored: StorageBeforeEnsure = storage;
  // Its entry in the queue stays until its tick, and then finds no task.
  if (stored.delayed_tasks) stored.delayed_tasks.delete(id);
}

function run_task(id: uint32, tick: uint32): void {
  const task = storage.delayed_tasks.get(id);
  if (!task) return;

  // Before the handler, which can create the next task of the same record.
  storage.delayed_tasks.delete(id);
  const handler = handlers.get(task.name);
  if (handler) handler.run(task.data, tick);
  else log(`Dropped the delayed task ${task.name}, because it has no handler`);
}

/**
 * Runs the tasks that are due, also those from before the tick, in the order of their ticks and then of their creation. A task
 * that a handler creates waits at least until the next call.
 */
export function run_due(tick: uint32): void {
  // An old save has no queue until a migration or ensure() adds it.
  const stored: StorageBeforeEnsure = storage;
  if (!stored.delayed_task_queue) return;
  for (const id of due_queue.take_due(stored.delayed_task_queue, tick)) run_task(id, tick);
}
