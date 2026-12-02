// Förberedelsemodul för testerna som alltid misslyckas, på det sätt `setup.with.mode` säger.
export default async function ({ with: values, fail, secret }) {
  if (values.mode === "secret") {
    secret("hemligt-789");
    fail("Inloggning med hemligt-789 nekades.");
  }
  throw "bara en sträng";
}
