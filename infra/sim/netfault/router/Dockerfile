# SPDX-License-Identifier: MIT
# Test-only NAT router for the network fault harness. Holds NET_ADMIN inside its
# own network namespace only; it never touches host networking.
FROM alpine@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN apk add --no-cache iptables=1.8.13-r0 iproute2=7.0.0-r0 iproute2-tc=7.0.0-r0
CMD ["sleep", "infinity"]
