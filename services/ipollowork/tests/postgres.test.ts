/** PostgreSQL migration and concurrent wallet guarantees. */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../src/app.js";
import { importSqlite } from "../src/import-sqlite.js";
import { ledgerEntry, wallet, settleOrder } from "../src/domain.js";
import { migrate, SERVICE_SCHEMA_VERSION } from "../src/database.js";
import { testConfig } from "./database.js";

test("SQLite import preserves identities and ledger, rejects nonempty targets and leaves the source unchanged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-import-test-"));
  const file = join(dir, "old.sqlite"),
    old = new DatabaseSync(file);
  old.exec(`CREATE TABLE user(id TEXT PRIMARY KEY,name TEXT,email TEXT,emailVerified INTEGER,createdAt INTEGER,updatedAt INTEGER);
    CREATE TABLE ledger(id TEXT PRIMARY KEY,user_id TEXT,amount INTEGER,balance_after INTEGER,reference TEXT,reason TEXT,actor_id TEXT,created_at INTEGER);
    CREATE TABLE resources(id TEXT PRIMARY KEY,owner_id TEXT,enterprise_id TEXT,kind TEXT,visibility TEXT,title TEXT,description TEXT,version TEXT,storage_key TEXT,mime TEXT,bytes INTEGER,sha256 TEXT,created_at INTEGER);
    PRAGMA user_version=8`);
  old
    .prepare("INSERT INTO user VALUES(?,?,?,?,?,?)")
    .run(
      "existing-user",
      "Existing",
      "existing@example.test",
      1,
      Date.now(),
      Date.now(),
    );
  old
    .prepare("INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?)")
    .run(
      "credit",
      "existing-user",
      1200,
      1200,
      "old-order",
      "Plan",
      null,
      Date.now(),
    );
  old
    .prepare("INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?)")
    .run(
      "debit",
      "existing-user",
      -200,
      1000,
      "old-call",
      "Usage",
      null,
      Date.now(),
    );
  old
    .prepare("INSERT INTO resources VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(
      "legacy-file",
      "existing-user",
      null,
      "attachment",
      "private",
      "Old output",
      "",
      "1.0.0",
      "oss/legacy/output.txt",
      "text/plain",
      3,
      "old-digest",
      1,
    );
  old.close();
  const config = await testConfig({
    DATA_DIR: dir,
    SERVICE_ORIGIN: "http://localhost:4785",
  });
  const service = await createService(config);
  try {
    assert.deepEqual(await importSqlite(service.store, file, config), {
      user: 1,
      ledger: 2,
      resources: 1,
    });
    assert.equal(
      (
        await service.store.one(
          "SELECT used_bytes FROM storage_quotas WHERE owner_id=?",
          "existing-user",
        )
      )?.used_bytes,
      3,
    );
    assert.equal(
      (
        await service.store.one(
          "SELECT expires_at FROM storage_objects WHERE id=?",
          "legacy-file",
        )
      )?.expires_at,
      null,
    );
    assert.equal((await wallet(service.store, "existing-user")).balance, 1000);
    assert.equal(
      (
        await service.store.one(
          'SELECT "emailVerified" FROM "user" WHERE id=?',
          "existing-user",
        )
      )?.emailVerified,
      true,
    );
    await assert.rejects(
      importSqlite(service.store, file, config),
      /must be empty/,
    );
    assert.equal((await wallet(service.store, "existing-user")).balance, 1000);
    const check = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(
        check.prepare("SELECT COUNT(*) AS n FROM ledger").get()?.n,
        2,
      );
    } finally {
      check.close();
    }
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("parallel debits cannot overspend or duplicate a wallet entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-wallet-test-"));
  const service = await createService(
    await testConfig({
      DATA_DIR: dir,
      SERVICE_ORIGIN: "http://localhost:4785",
    }),
  );
  try {
    const { user } = await service.auth.api.signUpEmail({
      body: {
        name: "Wallet",
        email: "wallet@example.test",
        password: "Wallet-test-password-2026",
      },
    });
    await service.store.transaction(() =>
      ledgerEntry(service.store, user.id, 100, "grant", "Grant"),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        service.store.transaction(() =>
          ledgerEntry(service.store, user.id, -30, "call-" + i, "Usage"),
        ),
      ),
    );
    const successful = results.filter(
      (result) => result.status === "fulfilled",
    ).length;
    assert(successful > 0 && successful <= 3);
    assert.equal(
      (await wallet(service.store, user.id)).balance,
      100 - successful * 30,
    );
    const recorded = await service.store.one(
      "SELECT reference FROM ledger WHERE amount<0 LIMIT 1",
    );
    await service.store.transaction(() =>
      ledgerEntry(
        service.store,
        user.id,
        -30,
        String(recorded!.reference),
        "Usage",
      ),
    );
    assert.equal(
      (await wallet(service.store, user.id)).balance,
      100 - successful * 30,
    );
    assert.equal(
      (
        await service.store.one(
          "SELECT SUM(amount) AS balance FROM ledger WHERE user_id=?",
          user.id,
        )
      )?.balance,
      100 - successful * 30,
    );
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent membership payments stack both terms when no credits are granted", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-membership-test-"));
  const service = await createService(await testConfig({ DATA_DIR: dir }));
  try {
    const {user} = await service.auth.api.signUpEmail({body:{name:"Member",email:"member@example.test",password:"Membership-fixture-password"}});
    const start=Date.now();
    context.mock.timers.enable({apis:["Date"],now:start});
    await service.store.run("INSERT INTO plans(id,name,kind,amount,currency,points,days,enabled,created_at) VALUES('term','Term','membership',9900,'CNY',0,30,1,?)",start);
    for(const id of ['order-a','order-b']) await service.store.run("INSERT INTO orders(id,user_id,plan_id,provider,status,amount,currency,points,days,created_at) VALUES(?,?,'term','stripe','pending',9900,'CNY',0,30,?)",id,user.id,start);
    await Promise.all(['order-a','order-b'].map(id=>settleOrder(service.store,id,id,9900,'CNY')));
    const terms=await service.store.all("SELECT expires_at FROM entitlements WHERE user_id=? ORDER BY expires_at",user.id);
    assert.deepEqual(terms.map(term=>term.expires_at),[start+30*86400000,start+60*86400000]);
  } finally { context.mock.timers.reset(); await service.close(); await rm(dir,{recursive:true,force:true}); }
});


async function removeOrganizationSpaceMigration(store: {run(sql:string):Promise<unknown>}, keepBoard = false) {
  if (!keepBoard) await store.run("DROP TABLE project_board_notices, project_board_tasks");
  await store.run(`
    DROP INDEX members_roster;
    DROP TABLE organization_conversation_recipients, organization_conversation_shares;
    DROP TABLE enterprise_mcp_oauth_pending, organization_member_notices,
      organization_publication_versions, organization_publications;
    ALTER TABLE enterprises DROP COLUMN description, DROP COLUMN logo, DROP COLUMN tab_order;
    ALTER TABLE departments DROP COLUMN parent_id;
    ALTER TABLE members DROP COLUMN employee_number, DROP COLUMN display_name, DROP COLUMN status;
    ALTER TABLE invitations ALTER COLUMN email SET NOT NULL, ALTER COLUMN expires_at SET NOT NULL, DROP COLUMN invitee_name, DROP COLUMN employee_number;
    ALTER TABLE audit DROP COLUMN enterprise_id;
    ALTER TABLE enterprise_mcp DROP COLUMN enabled, DROP COLUMN oauth_config;
    ALTER TABLE enterprise_grants DROP CONSTRAINT enterprise_grants_audience_kind_check;
    ALTER TABLE enterprise_grants ADD CONSTRAINT enterprise_grants_audience_kind_check
      CHECK(audience_kind IN ('all','department','member'));
    DELETE FROM service_schema WHERE version>=15;
  `);
}

test("upgrades the local board preview and retains its tasks and notifications", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-board-preview-migration-"));
  const config = await testConfig({ DATA_DIR: dir, SERVICE_ORIGIN: "http://localhost:4785" });
  const service = await createService(config);
  const { store } = service;
  try {
    await removeOrganizationSpaceMigration(store, true);
    await store.run("INSERT INTO service_schema(version) VALUES(15)");
    const { user } = await service.auth.api.signUpEmail({
      body: { name: "Owner", email: "board-preview@example.test", password: "Migration-fixture-password" },
    });
    await store.run("INSERT INTO enterprises(id,name,owner_id,created_at) VALUES('org','Preview',?,1)", user.id);
    await store.run("INSERT INTO projects(id,owner_id,enterprise_id,title,created_at) VALUES('project',?,'org','Preview',1)", user.id);
    await store.run(`INSERT INTO project_board_tasks(project_id,id,title,description,status,priority)
      VALUES('project','task','Saved task','','todo','normal')`);
    await store.run(`INSERT INTO project_board_notices(id,project_id,task_id,enterprise_id,recipient_id,kind,created_at,read_at)
      VALUES('notice','project','task','org',?,'assigned',1,2)`, user.id);
    await migrate(store, config);
    await migrate(store, config);
    assert.equal((await store.one("SELECT MAX(version) AS version FROM service_schema"))?.version, SERVICE_SCHEMA_VERSION);
    assert.equal((await store.one("SELECT title FROM project_board_tasks WHERE id='task'"))?.title, "Saved task");
    assert.equal((await store.one("SELECT read_at FROM project_board_notices WHERE id='notice'"))?.read_at, 2);
    assert.equal((await store.one("SELECT description FROM enterprises WHERE id='org'"))?.description, "");
    assert.equal((await store.one("SELECT COUNT(*) AS count FROM organization_conversation_shares"))?.count, 0);
  } finally { await service.close(); await rm(dir, { recursive: true, force: true }); }
});

test("schema seven removes the old per-account running-request constraint", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ipw-parallel-migration-"));
  const config = await testConfig({ DATA_DIR: dir, SERVICE_ORIGIN: "http://localhost:4785" });
  const service = await createService(config);
  try {
    await removeOrganizationSpaceMigration(service.store);
    await service.store.run("DROP TABLE organization_notification_deliveries; DROP TABLE organization_notifications");
    await service.store.run("DELETE FROM service_schema WHERE version>=7");
    await service.store.run("DROP TABLE enterprise_activity; DROP INDEX service_calls_enterprise_time; ALTER TABLE service_calls DROP COLUMN enterprise_id, DROP COLUMN department_id, DROP COLUMN model_id, DROP COLUMN is_job_poll, DROP COLUMN input_tokens, DROP COLUMN output_tokens");
    await service.store.run("CREATE UNIQUE INDEX service_calls_one_running ON service_calls(user_id) WHERE state='running'");
    await service.store.run("ALTER TABLE plans DROP COLUMN daily_points CASCADE, DROP COLUMN weekly_points");
    await service.store.run("ALTER TABLE orders DROP COLUMN checkout");
    await service.store.run("DROP INDEX service_calls_user_created; DROP INDEX orders_wechat_merchant");
    await service.store.run('DROP TABLE app_data_files; DROP TABLE cloud_runtime_leases');
    await service.store.run('ALTER TABLE projects DROP COLUMN creation_key, DROP COLUMN execution_mode');
    await service.store.run("ALTER TABLE invitations DROP COLUMN project_id, DROP COLUMN project_role");
    await service.store.run("DROP TABLE enterprise_mcp; ALTER TABLE projects DROP COLUMN deleted_at");
    await service.store.run(
      "ALTER TABLE enterprise_grants DROP CONSTRAINT enterprise_grants_asset_kind_check; " +
      "ALTER TABLE enterprise_grants ADD CHECK(asset_kind IN('package','skill','service'))",
    );
    await migrate(service.store, config);
    await migrate(service.store, config);
    assert.equal((await service.store.one("SELECT COUNT(*) AS total FROM pg_indexes WHERE schemaname=current_schema() AND indexname='service_calls_one_running'"))?.total, 0);
    assert.equal((await service.store.one("SELECT MAX(version) AS version FROM service_schema"))?.version, SERVICE_SCHEMA_VERSION);
    assert.equal((await service.store.one("SELECT COUNT(*) AS total FROM information_schema.columns WHERE table_schema=current_schema() AND ((table_name='plans' AND column_name IN ('daily_points','weekly_points')) OR (table_name='orders' AND column_name='checkout'))"))?.total, 3);
  } finally { await service.close(); await rm(dir, { recursive: true, force: true }); }
});

for (const history of ["mcp", "notifications"] as const) {
  test(`schema 14 reconciles schema 13 with ${history} and preserves existing rows`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "ipw-schema-14-"));
    const config = await testConfig({ DATA_DIR: dir });
    const service = await createService(config);
    try {
      const { user } = await service.auth.api.signUpEmail({
        body: { name: "Owner", email: "schema-owner@example.test", password: "Migration-fixture-password" },
      });
      await service.store.run("INSERT INTO enterprises VALUES('org','Fixture',?,1)", user.id);
      await removeOrganizationSpaceMigration(service.store);
      await service.store.run("DELETE FROM service_schema WHERE version=14");
      if (history === "mcp") {
        await service.store.run("DROP TABLE organization_notification_deliveries, organization_notifications");
        await service.store.run("INSERT INTO enterprise_mcp VALUES('mcp','org','Fixture MCP','','https://example.com/mcp',1)");
      } else {
        await service.store.run("DROP TABLE enterprise_mcp; ALTER TABLE projects DROP COLUMN deleted_at");
        await service.store.run(
          "ALTER TABLE enterprise_grants DROP CONSTRAINT enterprise_grants_asset_kind_check; " +
          "ALTER TABLE enterprise_grants ADD CHECK(asset_kind IN('package','skill','service'))",
        );
        await service.store.run("INSERT INTO organization_notifications VALUES('org','https://example.com/webhook',false,1)");
      }
      await migrate(service.store, config);
      await migrate(service.store, config);
      assert.equal((await service.store.one("SELECT MAX(version) AS version FROM service_schema"))?.version, SERVICE_SCHEMA_VERSION);
      assert.equal((await service.store.one("SELECT COUNT(*) AS total FROM enterprise_mcp"))?.total, history === "mcp" ? 1 : 0);
      assert.equal((await service.store.one("SELECT COUNT(*) AS total FROM organization_notifications"))?.total, history === "notifications" ? 1 : 0);
      assert.equal((await service.store.one("SELECT name FROM enterprises WHERE id='org'"))?.name, "Fixture");
    } finally {
      await service.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
