import { attachDatabasePool } from "@neon/functions";
import { Pool } from "pg";
import {
  handleAuditTrigger,
  processScheduledAuditBatch,
} from "../app/audit-worker.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required for the scheduled audit worker.");
}

const pool = new Pool({ connectionString: databaseUrl, max: 3 });
attachDatabasePool(pool);

export default {
  fetch(request: Request) {
    return handleAuditTrigger(request, () => processScheduledAuditBatch(pool));
  },
};
