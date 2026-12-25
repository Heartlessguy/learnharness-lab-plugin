import type { Lab } from "../lab/types.ts";
import type { Bind } from "../lab/validate.ts";

export const PLUGIN_ID = "labs-on-the-fly";
export const GATEWAY_IMAGE = "busybox:1.37";
export const BINDS_LABEL = "io.lhlab.binds";
export const projectOf = (id: string) => `lhlab-${id}`;

/**
 * compose.override.yaml: what the plugin adds to the lab, as JSON (which is YAML).
 * An internal network cuts the lab off the internet but cannot publish ports, so a tiny gateway
 * container that is also in an ordinary network forwards each port. See spike/docker-facts.md.
 */
export function renderOverride(lab: Lab, id: string, services: string[], volumes: string[], ports: Record<string, number>, binds: Bind[] = []): string {
  const labels = { "io.lhlab.id": id, "io.lhlab.plugin": PLUGIN_ID };
  // What a container really mounts. Compose would read a $ as a variable.
  const bindsLabel = (service: string) => JSON.stringify(binds.filter(b => b.service === service).map(({ source, writable }) => ({ source, writable }))).replaceAll("$", "$$$$");
  const gateway = (p: Lab["ports"][number]) => ({ image: GATEWAY_IMAGE, init: true, mem_limit: "16m", labels, networks: ["default", "edge"],
    command: ["nc", "-lk", "-p", String(p.containerPort), "-e", "nc", p.service, String(p.containerPort)], ports: [`127.0.0.1:${ports[p.name]}:${p.containerPort}`] });
  return JSON.stringify({
    name: projectOf(id),
    services: { ...Object.fromEntries(services.map(s => [s, { labels: { ...labels, [BINDS_LABEL]: bindsLabel(s) } }])), ...Object.fromEntries(lab.ports.map(p => [`lhlab-gw-${p.name}`, gateway(p)])) },
    volumes: Object.fromEntries(volumes.map(v => [v, { labels }])),
    networks: { default: { internal: !lab.requirements.internet, labels }, ...(lab.ports.length ? { edge: { labels } } : {}) },
  }, null, 2);
}
