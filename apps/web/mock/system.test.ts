// The mock answers 500 when a response breaks the contract, so 200 means every state still fits it.
import { expect, test } from "bun:test";
import { createMockApp } from "./app";
import { seedUsers } from "./fixtures";
import { offsiteStates } from "./system";

const base = "http://mock.test";

test("every off-site backup state reaches the admin page through the contract", async () => {
  const admin = seedUsers().find((u) => u.role === "admin");
  for (const offsite of offsiteStates) {
    const app = createMockApp({ offsite });
    const signIn = await app.fetch(
      new Request(`${base}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: admin?.email, password: admin?.password }),
      }),
    );
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const response = await app.fetch(
      new Request(`${base}/api/admin/system`, { headers: { cookie } }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { backups: { offsite: { health: string } } };
    expect(body.backups.offsite.health).toBe(offsite);
  }
});
