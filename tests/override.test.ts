import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import { renderOverride } from "../src/docker/override.ts";
import { fixture, labOf } from "./helpers.ts";

const lab = labOf(fixture("tiny")), labels = { "io.lhlab.id": "abc12345", "io.lhlab.plugin": "labs-on-the-fly" };
const render = (l = lab) => parse(renderOverride(l, "abc12345", ["web", "other"], ["data"], { web: 50123 }));

test("everything carries the labels of the lab", () => {
  const o = render();
  assert.equal(o.name, "lhlab-abc12345");
  for (const x of [o.services.web, o.services.other, o.services["lhlab-gw-web"], o.volumes.data, o.networks.default, o.networks.edge]) for (const [k, v] of Object.entries(labels)) assert.equal(x.labels[k], v);
});
test("only a gateway publishes a port, on loopback", () => {
  const o = render(), gw = o.services["lhlab-gw-web"];
  assert.deepEqual(gw.ports, ["127.0.0.1:50123:8080"]);
  assert.deepEqual(gw.networks, ["default", "edge"]);
  assert.deepEqual([gw.image, gw.mem_limit, gw.command], ["busybox:1.37", "16m", ["nc", "-lk", "-p", "8080", "-e", "nc", "web", "8080"]]);
  assert.equal(o.services.web.ports, undefined); assert.equal(o.services.web.networks, undefined);
});
test("without internet the lab network is internal", () => {
  assert.equal(render().networks.default.internal, true);
  assert.equal(render({ ...lab, requirements: { ...lab.requirements, internet: true } }).networks.default.internal, false);
  assert.equal(render().networks.edge.internal, undefined);
});
