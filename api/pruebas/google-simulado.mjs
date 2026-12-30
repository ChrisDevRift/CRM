// Google simulado: llaves propias, token endpoint que exige PKCE, secreto y redirect_uri
import crypto from "node:crypto";
const par = () => crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const buena = par(),
  otra = par();
const b = (x) => Buffer.from(x).toString("base64url");
export const G = {
  id: "cliente-falso",
  sec: "secreto-falso",
  cuenta: null,
  claims: {},
  llave: buena,
  kid: "k1",
  alg: "RS256",
  red: null,
  tg: [],
  pedidasLlaves: 0,
  cae: false,
  otra,
  codigos: new Map(),
  n: 0,
};
export const firmar = (p, llave = G.llave, kid = G.kid, alg = G.alg) => {
  const s = b(JSON.stringify({ alg, kid, typ: "JWT" })) + "." + b(JSON.stringify(p));
  return (
    s +
    "." +
    (alg == "none" ? "" : crypto.sign("sha256", Buffer.from(s), llave.privateKey).toString("base64url"))
  );
};
// el usuario acepta en la pantalla de Google: devuelve el code
export const aceptar = (url) => {
  const u = new URL(url),
    code = "c" + ++G.n;
  G.codigos.set(code, u.searchParams);
  return { code, state: u.searchParams.get("state") };
};
export const red = async (u, o) => {
  u = String(u);
  const J = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: h });
  if (u.includes("oauth2/v3/certs")) {
    G.pedidasLlaves++;
    return J(
      { keys: [{ ...buena.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] },
      200,
      { "cache-control": "public, max-age=20000" },
    );
  }
  if (u == "https://oauth2.googleapis.com/token") {
    if (G.cae) throw new Error("red");
    const f = new URLSearchParams(o.body),
      q = G.codigos.get(f.get("code"));
    G.codigos.delete(f.get("code"));
    if (
      !q ||
      f.get("client_secret") != G.sec ||
      f.get("client_id") != G.id ||
      f.get("redirect_uri") != q.get("redirect_uri") ||
      b(crypto.createHash("sha256").update(f.get("code_verifier")).digest()) != q.get("code_challenge") ||
      q.get("code_challenge_method") != "S256"
    )
      return J({ error: "invalid_grant" }, 400);
    return J({
      access_token: "ACCESO-GOOGLE",
      refresh_token: "REFRESCO-GOOGLE",
      id_token: firmar({
        iss: "https://accounts.google.com",
        aud: G.id,
        exp: Date.now() / 1000 + 3600,
        nonce: q.get("nonce"),
        email_verified: true,
        ...G.cuenta,
        ...G.claims,
      }),
    });
  }
  if (u.includes("api.telegram.org")) {
    G.tg.push(JSON.parse(o.body));
    return J({ ok: true, result: {} });
  }
  throw new Error("sin red " + u);
};
