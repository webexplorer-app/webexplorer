declare module 'sql.js' {
  export type SqlValue = string | number | Uint8Array | null;
  export interface QueryResult { columns: string[]; values: SqlValue[][]; }
  export class Database {
    constructor(data?: ArrayLike<number>);
    exec(sql: string, params?: SqlValue[]): QueryResult[];
    run(sql: string, params?: SqlValue[]): Database;
    export(): Uint8Array;
    close(): void;
  }
  export default function initSqlJs(options?: { locateFile?: (file: string) => string }): Promise<{ Database: typeof Database }>;
}
