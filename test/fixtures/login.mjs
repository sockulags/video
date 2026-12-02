// Förberedelsemodul för testerna: loggar in som användaren i `setup.with.user`.
export default async function login({ page, url, with: values, fail }) {
  if (typeof values.user !== "string" || !values.user) fail('setup.with behöver "user".');
  await page.goto(new URL("/login", url).toString());
  await page.fill("#user", values.user);
  await page.fill("#password", process.env.AGENT_VIDEO_TEST_PASSWORD ?? "");
  await page.click("button");
  await page.waitForURL((u) => u.pathname === "/", { timeout: 10_000 }).catch(() => fail(`Inloggningen som ${values.user} kom inte tillbaka till appen.`));
}
