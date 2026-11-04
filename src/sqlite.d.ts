// Minimal types for node:sqlite (Node 22). The repo's @types/node is v18 and doesn't ship them.
declare module 'node:sqlite' {
  type Value = null | number | bigint | string | Uint8Array;
  type Params = Value[] | [Record<string, Value>, ...Value[]];
  export interface StatementSync {
    run(...params: Value[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    get(...params: Value[]): Record<string, Value> | undefined;
    all(...params: Params): Record<string, Value>[];
  }
  export class DatabaseSync {
    constructor(path: string, options?: { open?: boolean });
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
