# Kobra discovery replies

Ported from bloodf/kobracontrol, `src/kobracontrol/locate.py` (`search_packet`, `lan_address`, `headers`, `is_printer_reply`), at revision `94c76fd64d3600c7a43801a0540c799c0d6f9570`. Copyright belongs to the upstream authors; licensed GPL-3.0-only. The upstream license is retained in [LICENSE](LICENSE).

Source: https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/locate.py

The address helper follows Python 3.14's `ipaddress.IPv4Address` classifications; these classifications can differ between Python releases. The Connector's existing discovery implementation has different validation and is not replaced by this port.
