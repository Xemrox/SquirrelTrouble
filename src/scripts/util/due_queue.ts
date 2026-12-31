// Entries in the order in which they are due. The first one is found without looking at the others.
//
// The list is a binary heap: no entry is due before its parent, which is the entry at (index - 1) / 2, rounded down.
// So adding or taking an entry moves only a few of them, also when thousands of trees grow.

import type { int32, uint32 } from "factorio:runtime";

export interface QueueEntry {
  tick: uint32;
  /** Of two entries for the same tick, the one with the lower id is first. */
  id: uint32;
}

function is_before(left: QueueEntry, right: QueueEntry): boolean {
  return left.tick === right.tick ? left.id < right.id : left.tick < right.tick;
}

/** The first entry has no parent. */
function parent_of(index: int32): int32 {
  return math.floor((index - 1) / 2);
}

export function add(queue: QueueEntry[], entry: QueueEntry): void {
  let index = queue.length;
  let parent = queue[parent_of(index)];
  while (parent && is_before(entry, parent)) {
    queue[index] = parent;
    index = parent_of(index);
    parent = queue[parent_of(index)];
  }
  queue[index] = entry;
}

/** Returns nothing for an entry without children. */
function first_child(queue: QueueEntry[], index: int32): LuaMultiReturn<[child: QueueEntry | undefined, index: int32]> {
  const left_index = index * 2 + 1;
  const left = queue[left_index];
  const right = queue[left_index + 1];
  if (left && right && is_before(right, left)) return $multi(right, left_index + 1);
  return $multi(left, left_index);
}

/** Moves up what is due before the entry, starting below the first place, and puts the entry in the place that gets free. */
function replace_first(queue: QueueEntry[], entry: QueueEntry): void {
  let index = 0;
  let [child, child_index] = first_child(queue, index);
  while (child && is_before(child, entry)) {
    queue[index] = child;
    index = child_index;
    [child, child_index] = first_child(queue, index);
  }
  queue[index] = entry;
}

/** Removes the entries that are due in the tick or were due before it, and returns their ids in their order. */
export function take_due(queue: QueueEntry[], tick: uint32): uint32[] {
  const ids: uint32[] = [];
  let first = queue[0];
  while (first && first.tick <= tick) {
    ids.push(first.id);
    const last = queue.pop();
    if (last && last !== first) replace_first(queue, last);
    first = queue[0];
  }
  return ids;
}
