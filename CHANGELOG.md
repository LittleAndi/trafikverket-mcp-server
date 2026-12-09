# Changelog

## [1.5.0](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.4.0...trafikverket-mcp-server-v1.5.0) (2026-12-09)


### Features

* add nearestStation to replacement stops without a signature ([#26](https://github.com/LittleAndi/trafikverket-mcp-server/issues/26)) ([#50](https://github.com/LittleAndi/trafikverket-mcp-server/issues/50)) ([ef1f4a3](https://github.com/LittleAndi/trafikverket-mcp-server/commit/ef1f4a3d5326971a86fd1860a5244509d2798c75))
* flag train messages without public text in get_train_messages ([#27](https://github.com/LittleAndi/trafikverket-mcp-server/issues/27)) ([#49](https://github.com/LittleAndi/trafikverket-mcp-server/issues/49)) ([314540d](https://github.com/LittleAndi/trafikverket-mcp-server/commit/314540dfca6ad1dcd727774c6f234d9c02f8fb09))


### Bug Fixes

* apply limit after sorting and radius per deviation in get_road_situations ([#18](https://github.com/LittleAndi/trafikverket-mcp-server/issues/18), [#19](https://github.com/LittleAndi/trafikverket-mcp-server/issues/19)) ([#36](https://github.com/LittleAndi/trafikverket-mcp-server/issues/36)) ([c648406](https://github.com/LittleAndi/trafikverket-mcp-server/commit/c6484063e4ad0d84dcfeddb441f76dfa1622d483))
* find road stretches that cross the search circle in get_road_situations ([#37](https://github.com/LittleAndi/trafikverket-mcp-server/issues/37)) ([#40](https://github.com/LittleAndi/trafikverket-mcp-server/issues/40)) ([ae4264c](https://github.com/LittleAndi/trafikverket-mcp-server/commit/ae4264c13adac9889c0851ee65f85d62553b83e0))
* handle ended events and empty public messages in get_train_messages ([#22](https://github.com/LittleAndi/trafikverket-mcp-server/issues/22), [#23](https://github.com/LittleAndi/trafikverket-mcp-server/issues/23)) ([#28](https://github.com/LittleAndi/trafikverket-mcp-server/issues/28)) ([5f7e875](https://github.com/LittleAndi/trafikverket-mcp-server/commit/5f7e8752055d32c2cf72d13648546eb93bf79dd8))
* keep delayed trains in get_train_announcements after minutesBack ([#14](https://github.com/LittleAndi/trafikverket-mcp-server/issues/14), [#15](https://github.com/LittleAndi/trafikverket-mcp-server/issues/15)) ([#48](https://github.com/LittleAndi/trafikverket-mcp-server/issues/48)) ([96314b4](https://github.com/LittleAndi/trafikverket-mcp-server/commit/96314b4d602141b193f29bcbfa7e8491ba01ccff))
* leave out ended impacts from affectedLocations in get_train_messages ([#31](https://github.com/LittleAndi/trafikverket-mcp-server/issues/31)) ([#41](https://github.com/LittleAndi/trafikverket-mcp-server/issues/41)) ([17939c3](https://github.com/LittleAndi/trafikverket-mcp-server/commit/17939c3e0473839ede530ff8f7775c5258029173))
* merge consecutive replacement stops and add delayBasis ([#25](https://github.com/LittleAndi/trafikverket-mcp-server/issues/25), [#17](https://github.com/LittleAndi/trafikverket-mcp-server/issues/17)) ([#29](https://github.com/LittleAndi/trafikverket-mcp-server/issues/29)) ([696add1](https://github.com/LittleAndi/trafikverket-mcp-server/commit/696add15bafcb2bc125a3adf68226ce99c26aff5))
* report toilet only when true in get_replacement_traffic ([#45](https://github.com/LittleAndi/trafikverket-mcp-server/issues/45)) ([#47](https://github.com/LittleAndi/trafikverket-mcp-server/issues/47)) ([de4d8e2](https://github.com/LittleAndi/trafikverket-mcp-server/commit/de4d8e2697befc11a783d96ec9307877d3fb8e2b))
* stop promising unreported fields in get_replacement_traffic ([#24](https://github.com/LittleAndi/trafikverket-mcp-server/issues/24)) ([#42](https://github.com/LittleAndi/trafikverket-mcp-server/issues/42)) ([3850806](https://github.com/LittleAndi/trafikverket-mcp-server/commit/3850806ebcb7fcd59176e63e6d66351c18deb4f4))
* use arrival times for departure and delay in get_replacement_traffic ([#34](https://github.com/LittleAndi/trafikverket-mcp-server/issues/34), [#43](https://github.com/LittleAndi/trafikverket-mcp-server/issues/43), [#44](https://github.com/LittleAndi/trafikverket-mcp-server/issues/44)) ([#46](https://github.com/LittleAndi/trafikverket-mcp-server/issues/46)) ([9f8ec0e](https://github.com/LittleAndi/trafikverket-mcp-server/commit/9f8ec0ed735a0627e0c80698c1c0fc3ff7b9e702))

## [1.4.0](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.3.1...trafikverket-mcp-server-v1.4.0) (2026-11-28)


### Features

* show data freshness with fetchedAt, lastUpdated and delay basis ([#13](https://github.com/LittleAndi/trafikverket-mcp-server/issues/13)) ([4371be8](https://github.com/LittleAndi/trafikverket-mcp-server/commit/4371be8aab41e2c8960b36dd93ccfa39d64069fe))

## [1.3.1](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.3.0...trafikverket-mcp-server-v1.3.1) (2026-11-06)


### Bug Fixes

* use JBS namespace for ReplacementTraffic query ([#9](https://github.com/LittleAndi/trafikverket-mcp-server/issues/9)) ([16e8638](https://github.com/LittleAndi/trafikverket-mcp-server/commit/16e8638cc8dc63bfc196dcca138cac5885583a2a))

## [1.3.0](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.2.0...trafikverket-mcp-server-v1.3.0) (2026-11-02)


### Features

* add get_railway_events tool ([#7](https://github.com/LittleAndi/trafikverket-mcp-server/issues/7)) ([e13a095](https://github.com/LittleAndi/trafikverket-mcp-server/commit/e13a0956d65938c95d7de436b8881d158303a905))

## [1.2.0](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.1.0...trafikverket-mcp-server-v1.2.0) (2026-11-02)


### Features

* add get_replacement_traffic tool ([#5](https://github.com/LittleAndi/trafikverket-mcp-server/issues/5)) ([d9801e8](https://github.com/LittleAndi/trafikverket-mcp-server/commit/d9801e8595dfe4cd5a403853bc60a3a8ad78ce1c))

## [1.1.0](https://github.com/LittleAndi/trafikverket-mcp-server/compare/trafikverket-mcp-server-v1.0.0...trafikverket-mcp-server-v1.1.0) (2026-11-02)


### Features

* add get_train_positions tool ([#3](https://github.com/LittleAndi/trafikverket-mcp-server/issues/3)) ([bcc3b77](https://github.com/LittleAndi/trafikverket-mcp-server/commit/bcc3b77c66e8d8bd0fa5c0f4c4052dd7d3a7bf87))

## 1.0.0 (2026-10-25)


### Features

* initial Trafikverket MCP server ([7679c2d](https://github.com/LittleAndi/trafikverket-mcp-server/commit/7679c2d29e344619237d3180a5141fb569b3f628))


### Bug Fixes

* query Trafikinfo with namespaces and replace retired TrainMessage ([#1](https://github.com/LittleAndi/trafikverket-mcp-server/issues/1)) ([c1d8c89](https://github.com/LittleAndi/trafikverket-mcp-server/commit/c1d8c8994bf7fd6ac011ecb0609ad765054a5bd4))
