/** Validate browser Origin against the configured public origin, never proxy host headers. */
export function isTrustedCustomerOrigin(request, env = process.env) {
  const origin = request.headers.get("origin");
  if (!origin) return true;

  const configured = env.CUSTOMER_CHECKOUT_ORIGIN;
  let expected;
  try { expected = new URL(configured); } catch { return false; }

  if (expected.origin !== configured || expected.username || expected.password) return false;
  const localHttp = env.NODE_ENV !== "production" && expected.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(expected.hostname);
  if (expected.protocol !== "https:" && !localHttp) return false;
  return origin === expected.origin;
}
