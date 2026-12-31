//! Copied into the pinned concord-tunnel crate as an example by check.sh.
mod concord_switch;

use concord_common::{Address, FlowMeta, InboundInfo, InboundKind, Network, ProcessInfo, RouteState};
use concord_config::{LoadOptions, Profile, load, parse_raw};
use concord_config::dns::{EnhancedMode, FakeIpFilterMode, PolicyKey, Upstream, UpstreamScheme};
use concord_config::provider::RuleSource;
use concord_rules::{Behavior, CompileEnv, MatchCtx, RouteProgram, RuleSet, RuleSetStore, Step};
use concord_rules::geo::GeoStore;
use serde_json::{Value, json};
use std::{collections::HashSet, env, fs, path::PathBuf, sync::Arc};

fn strings(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

fn upstreams(actual: &[Upstream], expected: &Value) {
    let texts: Vec<String> = actual.iter().map(|up| up.text.clone()).collect();
    assert_eq!(texts, strings(expected), "DNS upstreams changed at parse/load boundary");
}

fn config_contracts(profile: &Profile, config: &Value) {
    assert!(!profile.refuse_all);
    assert!(profile.quarantined.is_empty(), "{:?}", profile.quarantined);
    assert!(profile.refused_groups.is_empty(), "{:?}", profile.refused_groups);
    assert_eq!(profile.proxies.len(), config["proxies"].as_array().unwrap().len());
    assert_eq!(profile.rule_providers.len(), config["rule-providers"].as_object().unwrap().len());
    assert_eq!(profile.rules.iter().map(str::to_string).collect::<Vec<_>>(), strings(&config["rules"]));
    let expected_groups = config["proxy-groups"].as_array().unwrap();
    assert_eq!(profile.groups.iter().filter(|g| !g.builtin_global).count(), expected_groups.len());
    for expected in expected_groups {
        let name = expected["name"].as_str().unwrap();
        let group = profile.groups.iter().find(|g| g.name == name).unwrap();
        assert_eq!(group.kind.as_str(), expected["type"].as_str().unwrap(), "{name}");
        assert_eq!(group.default_selected, expected["default-selected"].as_str().unwrap_or(""), "{name}");
        assert_eq!(group.hidden, expected["hidden"].as_bool().unwrap_or(false), "{name}");
        let mut members = expected.get("proxies").map(strings).unwrap_or_default();
        if expected["include-all"].as_bool().unwrap_or(false) {
            // This fixture has exactly one HK and one US node. Concord expands include-all
            // in node-name order; explicit aggregate children stay ahead of the expansion.
            let mut nodes: Vec<String> = profile.proxies.iter().map(|p| p.name.clone()).collect();
            nodes.sort();
            nodes.retain(|node| match name {
                "香港聚合" | "香港自动" => node.starts_with("香港"),
                "美国聚合" | "美国自动" => node.starts_with("美国"),
                "自动选择" => true,
                _ => panic!("unexpected include-all group {name}"),
            });
            members.extend(nodes);
        }
        assert_eq!(group.proxies, members, "{name}");
        if let Some(used) = expected.get("use") {
            assert_eq!(group.use_providers, strings(used), "{name}");
        } else {
            assert!(group.use_providers.is_empty(), "{name}");
        }
        assert_eq!(group.disable_udp, expected["disable-udp"].as_bool().unwrap_or(false), "{name}");
    }
    assert!(profile.groups.iter().any(|g| g.builtin_global && g.name == "GLOBAL"));
    let dns = &profile.dns;
    assert!(dns.enable && dns.respect_rules && dns.direct_nameserver_follow_policy);
    assert!(!dns.ipv6 && !dns.prefer_h3);
    assert_eq!(dns.enhanced_mode, EnhancedMode::FakeIp);
    assert_eq!(dns.fake_ip_filter_mode, FakeIpFilterMode::Blacklist);
    assert_eq!(dns.fake_ip_range.unwrap().prefix, 16);
    assert_eq!(dns.fake_ip_filter, strings(&config["dns"]["fake-ip-filter"]));
    assert!(dns.fallback.is_empty());
    assert!(dns.direct_nameserver.is_empty());
    for (actual, field) in [
        (&dns.nameserver, "nameserver"),
        (&dns.default_nameserver, "default-nameserver"),
        (&dns.proxy_server_nameserver, "proxy-server-nameserver"),
    ] {
        upstreams(actual, &config["dns"][field]);
    }
    assert!(dns.nameserver.iter().all(|up| up.proxy.as_deref() == Some("国外流量") && up.scheme == UpstreamScheme::Https));
    assert!(dns.default_nameserver.iter().all(|up| up.scheme == UpstreamScheme::Https && up.is_pure_ip()));
    assert!(dns.proxy_server_nameserver.iter().all(|up| up.proxy.as_deref() == Some("DIRECT")));
    let policies = config["dns"]["nameserver-policy"].as_object().unwrap();
    assert_eq!(dns.nameserver_policy.len(), policies.len());
    for (parsed, (key, expected)) in dns.nameserver_policy.iter().zip(policies) {
        let expected_key = if key.to_ascii_lowercase().starts_with("rule-set:") {
            PolicyKey::RuleSet(key[9..].to_string())
        } else {
            PolicyKey::Domain(key.clone())
        };
        assert_eq!(parsed.key, expected_key, "DNS policy order or spelling changed");
        if let PolicyKey::RuleSet(name) = &parsed.key {
            assert!(profile.rule_providers.iter().any(|p| &p.name == name), "missing DNS provider {name}");
        }
        upstreams(&parsed.servers, expected);
    }
    assert_eq!(dns.nameserver_policy[0].key, PolicyKey::RuleSet("SKULL_Lan".into()));
    assert_eq!(dns.nameserver_policy[0].servers[0].scheme, UpstreamScheme::System);
    assert!(profile.store_fake_ip);
    // Built-in names are 'static while group and proxy names borrow `profile`; own all of them.
    let known: HashSet<String> = concord_config::builtin::names().map(str::to_string)
        .chain(profile.groups.iter().map(|g| g.name.clone()))
        .chain(profile.proxies.iter().map(|p| p.name.clone())).collect();
    assert!(dns.upstream_proxy_names().all(|name| known.contains(name)));
    let warnings = profile.warnings();
    println!("Concord load report: {}", serde_json::to_string(&warnings).unwrap());
    // The final unconditional REJECT is deliberately kept after MATCH, not silently removed.
    assert_eq!(warnings.len(), 1, "unexpected load report: {warnings:?}");
    assert_eq!(warnings[0].code(), "rule_unreachable");
    assert_eq!(warnings[0].path(), "rules");
    assert_eq!(warnings[0].level(), concord_config::Level::Info);
}

fn populate(profile: &Profile, bundle: &Value, env: &CompileEnv) {
    for provider in &profile.rule_providers {
        let behavior = Behavior::from(provider.behavior.unwrap());
        let mut entries = match &provider.source {
            RuleSource::Inline { payload } => payload.clone(),
            _ => provider.fallback.clone(),
        };
        if let Some(extra) = bundle["overlays"].get(&provider.name) {
            entries.extend(strings(extra));
        }
        // Original built-ins/fallbacks plus explicitly synthetic remote membership.
        // No HTTP/file content is fetched, and MRS transport itself is outside this check.
        let parsed = RuleSet::from_entries(behavior, &entries, env);
        assert!(parsed.warnings.is_empty(), "{}: {:?}", provider.name, parsed.warnings);
        assert!(parsed.geo_faults.is_empty(), "{}: {:?}", provider.name, parsed.geo_faults);
        let handle = env.rule_sets.declare(&provider.name, behavior);
        assert!(handle.store(parsed.set), "{} rejected its own behavior", provider.name);
    }
}

fn drive(program: &RouteProgram, geo: &GeoStore, probe: &Value) -> (usize, String, u32) {
    let host = probe["host"].as_str().unwrap();
    let port = u16::try_from(probe["port"].as_u64().unwrap_or(443)).unwrap();
    let dst = if let Some(ip) = probe["ip"].as_str() {
        Address::Socket(std::net::SocketAddr::new(ip.parse().unwrap(), port))
    } else {
        Address::Domain(host.into(), port)
    };
    let kind = if probe["kind"] == "inner" { InboundKind::Inner } else { InboundKind::Http };
    let flow = FlowMeta {
        dscp: 0,
        network: if probe["network"] == "udp" { Network::Udp } else { Network::Tcp },
        inbound: InboundInfo::new(kind),
        src: ([127, 0, 0, 1], 50000).into(),
        dst,
    };
    let mut state = RouteState::seed(&flow.dst);
    let context = MatchCtx::new(geo);
    let mut run = program.start();
    if let Some(sub) = probe["sub_rule"].as_str() { run.restart(Some(sub)); }
    let mut ip_lookups = 0;
    let mut skipped = None;
    for _ in 0..10_000 {
        match run.step(&flow, &state, &context) {
            Step::NeedIp => {
                assert!(!state.ip_resolved, "repeated IP request: {probe}");
                ip_lookups += 1;
                // Test data fulfils the request; no DNS call is made.
                state.ip = probe["resolve"].as_str().map(|ip| ip.parse().unwrap());
                state.ip_resolved = true;
            }
            Step::NeedProcess => {
                assert!(!state.process_looked_up, "repeated process request: {probe}");
                state.process = probe["process"].as_str().map(|name| Arc::new(ProcessInfo {
                    uid: None, name: name.into(), path: "/synthetic.example/process".into(),
                }));
                state.process_looked_up = true;
            }
            Step::NeedScript { name, .. } => panic!("unexpected script request {name}"),
            Step::Done => panic!("no target for {probe}"),
            Step::Candidate { target, rule } => {
                if skipped.is_none() && let Some(skip) = probe["skip"].as_str() {
                    assert_eq!(target, skip, "wrong first candidate: {probe}");
                    skipped = Some(rule.index());
                    run.skip(); // Simulate an outbound that declined UDP.
                    continue;
                }
                if let Some(previous) = skipped {
                    assert_eq!(target, "REJECT", "protected route fell through: {probe}");
                    assert_eq!(rule.index(), previous + 1, "REJECT is not adjacent: {probe}");
                }
                assert_eq!(probe.get("skip").is_some(), skipped.is_some());
                let result = (rule.index(), target.to_string(), ip_lookups);
                let _ = run.finish();
                return result;
            }
        }
    }
    panic!("routing cursor did not terminate: {probe}");
}

fn check_probe(program: &RouteProgram, geo: &GeoStore, probe: &Value) {
    let (_, target, lookups) = drive(program, geo, probe);
    if let Some(expected) = probe["target"].as_str() {
        assert_eq!(target, expected, "{probe}");
    } else {
        let forbidden = probe["not_target"].as_str().unwrap();
        assert_ne!(target, forbidden, "exact inline host unexpectedly matched a subdomain: {probe}");
    }
    if let Some(expected) = probe["ip_lookups"].as_u64() {
        assert_eq!(u64::from(lookups), expected, "{probe}");
    }
}

fn negative_controls(config: &Value) {
    let rejects = |mutated: Value| {
        let result = load(&serde_json::to_vec(&mutated).unwrap(), &LoadOptions::default());
        assert!(result.is_err(), "invalid control config was accepted");
        println!("Concord rejected invalid control: {}", result.unwrap_err());
    };
    let mut missing_target = config.clone();
    missing_target["rules"] = json!(["MATCH,missing-host.example"]);
    rejects(missing_target);
    let mut missing_provider = config.clone();
    missing_provider["rule-providers"].as_object_mut().unwrap().remove("SKULL_Lan");
    rejects(missing_provider);
    let mut unsafe_dns = config.clone();
    unsafe_dns["dns"]["proxy-server-nameserver"] = json!([]);
    rejects(unsafe_dns);
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = env::args().collect();
    assert_eq!(args.len(), 3, "expected repository root and evidence directory");
    let work = PathBuf::from(&args[2]);
    let bundle: Value = serde_json::from_slice(&fs::read(work.join("cases.json")).unwrap()).unwrap();
    let geo_dir = work.join("empty-geo");
    fs::create_dir(&geo_dir).unwrap();
    let mut checked = 0usize;
    for case in bundle["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let config = &case["config"];
        let bytes = serde_json::to_vec(config).unwrap(); // JSON is the YAML flow form; preserve document order.
        let raw = parse_raw(&bytes).unwrap_or_else(|err| panic!("{name}: raw parse: {err}"));
        let raw_json = raw.to_json();
        assert_eq!(raw_json["rule"], config["rules"]); // This upstream API returns `rule`, not `rules`.
        assert_eq!(raw_json["proxy-groups"], config["proxy-groups"]);
        assert_eq!(raw_json["rule-providers"], config["rule-providers"]);
        assert_eq!(raw.rules.iter().count(), config["rules"].as_array().unwrap().len());
        let profile = load(&bytes, &LoadOptions::default()).unwrap_or_else(|err| panic!("{name}: load: {err}"));
        config_contracts(&profile, config);
        negative_controls(config);
        for merge_min in [2, 1000] {
            let geo = Arc::new(GeoStore::new(geo_dir.clone()));
            let sets = Arc::new(RuleSetStore::new());
            let mut env = CompileEnv::new(geo.clone(), sets);
            env.merge_min = merge_min;
            let known: HashSet<String> = concord_config::builtin::names().map(str::to_string)
                .chain(profile.groups.iter().map(|g| g.name.clone()))
                .chain(profile.proxies.iter().map(|p| p.name.clone())).collect();
            env.known_target = Some(Box::new(move |target| known.contains(target)));
            populate(&profile, &bundle, &env);
            let program = RouteProgram::compile_lines(&profile.rules, &profile.sub_rules, &env)
                .unwrap_or_else(|err| panic!("{name}: compile: {err}"));
            assert_eq!(program.len(), profile.rules.iter().count());
            assert!(program.deferred_geo().is_empty());
            let tunnel = concord_switch::install(profile.clone(), program, geo.clone(), &work);
            let runtime = tunnel.runtime().unwrap();
            checked += concord_switch::check(&tunnel, &runtime.outbounds).await;
            let program = &runtime.program;
            for probe in bundle["probes"].as_array().unwrap() {
                check_probe(program, &geo, probe);
                checked += 1;
            }
            // Swap the live set, rather than appending a simulated download to the fallback.
            // The competing Microsoft set stays loaded. No downloader or DNS engine is involved.
            for (provider, behavior, entry) in [
                ("SKULL_GitHub", Behavior::Domain, "replacement.example"),
                ("SKULL_China", Behavior::Domain, "new-domestic.example"),
                ("SKULL_CustomDirect", Behavior::Domain, "+.qianwenaiapi.com"),
                ("SKULL_LanIP", Behavior::IpCidr, "192.0.2.5/32"),
            ] {
                let parsed = RuleSet::from_entries(behavior, [entry], &env);
                assert!(parsed.warnings.is_empty() && parsed.geo_faults.is_empty());
                assert!(env.rule_sets.get(provider).unwrap().store(parsed.set));
            }
            for probe in [
                json!({"host":"api.github.com", "target":"Microsoft"}),
                json!({"host":"replacement.example", "target":"GitHub"}),
                json!({"host":"fallback-only.cn", "target":"漏网之鱼"}),
                json!({"host":"new-domestic.example", "target":"DIRECT"}),
                json!({"host":"cn-beijing.maas.qianwenaiapi.com", "target":"DIRECT"}),
                json!({"host":"ap-southeast-1.maas.qianwenaiapi.com", "target":"国产 AI 国际版"}),
                json!({"host":"us-east-1.maas.qianwenaiapi.com", "target":"REJECT", "network":"udp", "skip":"国产 AI 国际版"}),
                json!({"host":"", "ip":"192.168.1.1", "target":"漏网之鱼"}),
                json!({"host":"", "ip":"192.0.2.5", "target":"DIRECT"}),
            ] {
                check_probe(program, &geo, &probe);
                checked += 1;
            }
            if profile.sub_rules.contains_key("host-branch") {
                for (host, target) in [("branch.example", "legacy-host"), ("miss.example", "REJECT")] {
                    check_probe(program, &geo, &json!({"host": host, "target": target, "sub_rule": "host-branch"}));
                    checked += 1;
                }
            }
            println!("PASS Concord {name}: {} rules, {} declared groups, merge_min={merge_min}", program.len(), config["proxy-groups"].as_array().unwrap().len());
        }
    }
    println!("PASS Concord config, rules, groups and tunnel APIs: {checked} synthetic route assertions; no network requests");
}
