---
key: network-analysis
name: Network Analysis
version: 1
keywords: [network, traffic, http, https, api, endpoint, request, response, socket, tcp, udp, dns, proxy, intercept, packet, port, listener, connection, websocket, grpc, protobuf, rest, graphql]
supportedOutcomes: [orientation, applicability, reachability, root_cause, exploitability_assessment]
requiredInputs: []
stageTemplate: [{"key":"inventory","purpose":"Map processes configurations endpoints and protocols","maxImpact":"none"},{"key":"observe","purpose":"Collect bounded connection and traffic evidence","maxImpact":"medium"},{"key":"review","purpose":"Assess transport and data-handling findings","maxImpact":"none"}]
qualityRules: [map endpoints before interception, never retain live bearer credentials as evidence, distinguish observed transport behavior from inferred server behavior]
toolPolicyHints: [prefer static endpoint metadata and passive connection evidence first, justify trust instrumentation from a named criterion, redact authentication material]
---

Map active connections and persisted endpoint metadata before proposing interception or protocol manipulation.

## Planning-only sequence

1. Inventory relevant processes, configuration, manifests, known hosts, ports, and protocols.
2. Define passive or read-only evidence collection sufficient to establish endpoint ownership and reachability.
3. Introduce runtime hooks only for a named payload, trust, or protocol criterion that passive evidence cannot satisfy.
4. Redact credentials, cookies, tokens, personal data, and sensitive headers from retained evidence.
5. Distinguish client observations from claims about remote services and record all evidentiary limitations.

Do not execute tools, bypass controls, or claim observations during planning. Ask for missing process identity, authorization boundaries, target endpoints, or data-retention constraints.
