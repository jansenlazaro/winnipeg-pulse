// Railway infrastructure as code for Winnipeg Pulse.
// Review changes with `railway config plan`, apply them with `railway config apply`.
//
// One small web service, no database, no volume: the app keeps everything in
// memory and rebuilds it from the upstream open-data feeds.

import { defineRailway, project, service } from "railway/iac";

export default defineRailway(() => {
  const web = service("web", {
    // No source: the code is deployed from this directory with `railway up`.
    start: "node server/index.js",
    healthcheck: "/healthz",
    healthcheckTimeout: 60,
    deploy: {
      // Sleep when nobody is using the map (the app makes no outbound calls
      // without viewers), and wake on the next request. Set to false to keep it
      // always warm; idle it uses well under 100 MB.
      sleepApplication: true,
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 5,
      // Ceiling on CPU and memory: 1 vCPU, 512 MB. This does not cap the bill by
      // itself (data sent is billed separately); server/lib/guard.js limits that.
      limitOverride: { containers: { cpu: 1, memoryBytes: 512 * 1024 * 1024 } },
    },
    env: {
      NODE_ENV: "production",
    },
  });

  return project("winnipeg-pulse", {
    resources: [web],
    variables: {
      // The two free API keys are secrets: set them with `railway variable set`
      // (see README) and this file leaves them alone.
      ignore: ["web/WINNIPEG_TRANSIT_API_KEY", "web/MB511_API_KEY"],
    },
  });
});
