import test from "node:test";
import assert from "node:assert/strict";
import { ajustarPagina, ajustarPainel, criarPasse, lerPasse, organizarPaineis, permitido } from "../src/services/grafanaService.js";

test("passe: só vale assinado, dentro do prazo e para a pessoa", () => {
    const agora = 1e12, p = criarPasse(7, "s", agora);
    assert.equal(lerPasse(p, "s", agora), 7);
    assert.equal(lerPasse(p, "s", agora + 11 * 3600e3), 7);
    assert.equal(lerPasse(p, "s", agora + 25 * 3600e3), null);
    assert.equal(lerPasse(p, "outro", agora), null);
    assert.equal(lerPasse(p.replace(/^7/, "8"), "s", agora), null);
    assert.equal(lerPasse("", "s", agora), null);
});
test("só leitura: páginas e consultas passam, o resto não", () => {
    const zab = (method) => Buffer.from(JSON.stringify({ method }));
    for (const c of ["/", "/d/abc/x", "/public/build/a.js", "/api/search", "/api/dashboards/uid/abc", "/api/frontend/settings", "/bootdata"]) assert.ok(permitido("GET", c), c);
    for (const c of ["/login", "/logout", "/admin/users", "/api/admin/settings", "/api/datasources/proxy/1/x", "/api/live/ws", "/d/../admin", "/public/%2e%2e/admin", "/api/serviceaccounts/search"]) assert.ok(!permitido("GET", c), c);
    assert.ok(permitido("POST", "/api/ds/query", Buffer.from("{}")));
    const z = "/api/datasources/uid/deh79grg9p24gf/resources/zabbix-api";
    assert.ok(permitido("POST", z, zab("item.get")));
    for (const m of ["host.delete", "item.update", "script.execute", "user.login"]) assert.ok(!permitido("POST", z, zab(m)), m);
    assert.ok(!permitido("POST", z, Buffer.from("x")));
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.ok(!permitido(m, "/api/dashboards/db", Buffer.from("{}")));
});
test("página do Grafana passa a usar o caminho com o passe", () => {
    const r = ajustarPagina('<base href="/" /><script>x={"appSubUrl":"","liveEnabled":true}</script>', "/monitoramento/p");
    assert.equal(r, '<base href="/monitoramento/p/" /><script>x={"appSubUrl":"/monitoramento/p","liveEnabled":false}</script>');
});
test("imagens e links dos painéis apontam para o caminho com o passe", () => {
    const j = JSON.stringify({ html: '<img src="/public/img/a.png"><a href="/d/x/y">', url: "/d/x/y", t: "https://x/public/a" });
    assert.deepEqual(JSON.parse(ajustarPainel(j, "/m/p")), { html: '<img src="/m/p/public/img/a.png"><a href="/m/p/d/x/y">', url: "/d/x/y", t: "https://x/public/a" });
});
test("lista por pasta: Geral primeiro, antigos no fim, sem repetir AcessaNET no nome", () => {
    const d = (folderTitle, title) => ({ type: "dash-db", uid: title, folderTitle, title });
    const r = organizarPaineis([d(".deprecated", "Home old"), d("OLT", "AcessaNET - OLTs"), d("GERAL", "AcessaNET - Home "), { type: "dash-folder", title: "BGP" }, d("BGP", "AcessaNet - BGP")]);
    assert.deepEqual(r.map((g) => [g.pasta, g.antiga, g.paineis.map((p) => p.titulo)]), [["GERAL", false, ["Home"]], ["BGP", false, ["BGP"]], ["OLT", false, ["OLTs"]], ["Antigos", true, ["Home old"]]]);
});
