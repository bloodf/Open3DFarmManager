# SPDX-License-Identifier: MIT
# Test-only NAT router for the network fault harness. Holds NET_ADMIN inside its
# own network namespace only; it never touches host networking.
FROM alpine@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache iptables=1.8.13-r0 iproute2=7.0.0-r0 iproute2-tc=7.0.0-r0
CMD ["sleep", "infinity"]
