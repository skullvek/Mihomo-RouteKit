//! Route previews use Concord's selector, outbound resolution and tunnel rule walk.
//! Only the terminal nodes and I/O are synthetic. No background tasks are started.
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;
use concord_common::scripts::ScriptSlot;
use concord_common::{
    Address, BoxStream, DialCx, DialEnv, FlowMeta, InboundInfo, InboundKind, IpVersion, Network,
    NullSink, Outbound, OutboundInfo, OutboundKind, PacketSession, SockOpts, SocketFactory, Tasks,
};
use concord_config::Profile;
use concord_config::proxy::ProxyDef;
use concord_dns::{NoRules, Resolver, ResolverDeps};
use concord_download::{FetchError, FetchHead, FetchRequest, Fetcher};
use concord_group::{
    BuildFailure, Built, Builtin, GroupDeps, NoDefaults, NodeFactory, Outbounds, Resolved,
    RouteMoved, SelectionStore, Touch,
};
use concord_net::LoopbackGuard;
use concord_platform::{HomeDir, NativePlatform};
use concord_rules::RouteProgram;
use concord_rules::geo::GeoStore;
use concord_tls::TrustStore;
use concord_tunnel::sniff::Dispatcher;
use concord_tunnel::{ConnTable, ExplainFlow, LiveOptions, Runtime, RuntimeParts, Tunnel};
use serde_json::{Map, Value};
use tokio::io::AsyncWrite;
use tokio::net::{TcpStream, UdpSocket};

const ADS: &str = "广告拦截";

struct Leaf(OutboundInfo);

impl Leaf {
    fn named(name: &str, kind: OutboundKind, udp: bool) -> Arc<dyn Outbound> {
        Arc::new(Self(OutboundInfo {
            name: Arc::from(name),
            kind,
            addr: Arc::from(""),
            udp,
            provider: None,
            ip_version: IpVersion::Dual,
        }))
    }
}

#[async_trait]
impl Outbound for Leaf {
    fn info(&self) -> &OutboundInfo {
        &self.0
    }

    async fn connect(&self, _: &DialCx<'_>, _: &Address) -> io::Result<BoxStream> {
        panic!("route preview attempted a TCP dial")
    }

    async fn associate(&self, _: &DialCx<'_>, _: &Address) -> io::Result<Arc<dyn PacketSession>> {
        panic!("route preview attempted a UDP association")
    }
}

struct Offline;

impl NodeFactory for Offline {
    fn builtin(&self, which: Builtin) -> Arc<dyn Outbound> {
        let (name, kind) = match which {
            Builtin::Direct => ("DIRECT", OutboundKind::Direct),
            Builtin::Reject => ("REJECT", OutboundKind::Reject),
            Builtin::RejectReply(name) => (name, OutboundKind::Reject),
            Builtin::RejectDrop => ("REJECT-DROP", OutboundKind::RejectDrop),
            Builtin::Compatible => ("COMPATIBLE", OutboundKind::Compatible),
            Builtin::Pass => ("PASS", OutboundKind::Pass),
            Builtin::PassRule => ("PASS-RULE", OutboundKind::PassRule),
        };
        Leaf::named(name, kind, true)
    }

    fn build_def(&self, def: &ProxyDef) -> Result<Arc<dyn Outbound>, BuildFailure> {
        assert_eq!(def.kind.type_name(), "ss");
        Ok(Leaf::named(&def.name, OutboundKind::Shadowsocks, def.common.udp))
    }

    fn build_map(&self, _: &Map<String, Value>, _: &mut dyn FnMut(&ProxyDef)) -> Result<Built, String> {
        panic!("expected only static fixture nodes")
    }
}

#[async_trait]
impl SocketFactory for Offline {
    async fn connect_tcp(&self, _: SocketAddr, _: &SockOpts) -> io::Result<TcpStream> {
        panic!("route preview attempted a TCP connection")
    }

    fn bind_udp(&self, _: IpAddr, _: &SockOpts) -> io::Result<UdpSocket> {
        panic!("route preview attempted to bind a UDP socket")
    }
}

#[async_trait]
impl Fetcher for Offline {
    async fn get_into(
        &self,
        _: FetchRequest,
        _: &mut (dyn AsyncWrite + Send + Unpin),
    ) -> Result<FetchHead, FetchError> {
        panic!("route preview attempted a provider download")
    }
}

impl RouteMoved for Offline {
    fn moved(&self) {}
}

pub fn install(mut profile: Profile, program: RouteProgram, geo: Arc<GeoStore>, work: &Path) -> Tunnel {
    let tasks = Tasks::current(Default::default(), Default::default());
    let table = ConnTable::new(Arc::new(NullSink), tasks.clone());
    let tunnel = Tunnel::new(table, LoopbackGuard::new(false), tasks.clone());
    let upstreams = tunnel.dns_upstreams();
    let platform = Arc::new(NativePlatform::new());
    let scripts = Arc::new(ScriptSlot::default());
    let trust = TrustStore::new(&[], Vec::new());
    profile.dns.enable = false;
    let dns = Resolver::new(&profile.dns, &profile.hosts, ResolverDeps {
        sockets: Arc::new(Offline),
        trust: trust.clone(),
        events: Arc::new(NullSink),
        platform: platform.clone(),
        rules: Arc::new(NoRules),
        dialer: upstreams.general(),
        own_dialer: upstreams.own(),
        sock_opts: SockOpts::default(),
        ipv6: false,
        store_fake_ip: false,
        tasks: tasks.clone(),
        scripts: scripts.clone(),
        mesh: None,
    }).unwrap();
    let resolver = dns.clone();
    let outbounds = Outbounds::build(&mut profile, GroupDeps {
        selections: Arc::new(SelectionStore::new()),
        env: Arc::new(move |nodes| DialEnv {
            sockets: Arc::new(Offline),
            resolver: resolver.clone(),
            nodes,
            events: Arc::new(NullSink),
            sock_opts: SockOpts::default(),
            tcp_concurrent: false,
            ipv6: false,
            mesh: None,
        }),
        fetcher: Arc::new(Offline),
        events: Arc::new(NullSink),
        route: Arc::new(Offline),
        options: Arc::new(NoDefaults),
        default_url: Default::default(),
        home: Arc::new(HomeDir::new(work)),
        trust,
        factory: Arc::new(Offline),
        extra_builtins: Vec::new(),
        tasks,
    }).unwrap();
    tunnel.install(Runtime::new(RuntimeParts {
        program,
        outbounds,
        dns,
        sniffer: Arc::new(Dispatcher::new(Default::default())),
        geo,
        platform,
        scripts,
        upstreams,
        live: LiveOptions::default(),
    }));
    tunnel
}

pub async fn check(tunnel: &Tunnel, outbounds: &Outbounds) -> usize {
    let group = outbounds.group(ADS).unwrap();
    let mut checked = 0;
    // Leave the initial selection untouched so the first probes exercise the real default.
    for choice in [None, Some("PASS"), Some("REJECT")] {
        if let Some(name) = choice {
            assert!(outbounds.select(ADS, name).await.unwrap(), "selection did not move to {name}");
        }
        let selected = choice.unwrap_or("REJECT");
        for network in [Network::Tcp, Network::Udp] {
            for (host, provider, target, chain) in [
                ("ad-service.example", "SKULL_Google", "Google", &["香港01", "全球手动", "Google"][..]),
                ("ad-local.example", "SKULL_AppleCN", "DIRECT", &["DIRECT"][..]),
            ] {
                let meta = FlowMeta {
                    network,
                    inbound: InboundInfo::new(InboundKind::Socks5),
                    src: ([127, 0, 0, 1], 50000).into(),
                    dst: Address::new(host, 443),
                    dscp: 0,
                };
                assert_eq!(group.now(&meta), selected);
                // Unknown targets would also fall through. Require an actual PASS resolution.
                match (selected, outbounds.resolve(ADS, &meta, Some(host), Touch::No)) {
                    ("PASS", Resolved::Pass) => {}
                    ("REJECT", Resolved::Route { leaf, udp: true, .. }) => {
                        assert_eq!(leaf.info().kind, OutboundKind::Reject);
                    }
                    _ => panic!("unexpected {selected} resolution for {network:?} {host}"),
                }
                let route = tunnel.explain_flow(ExplainFlow {
                    meta, dst_ip: None, sniff_host: None, dscp: 0, process: None,
                }).await.unwrap();
                let expected = if selected == "PASS" {
                    (provider, target, chain)
                } else {
                    ("SKULL_Ads", ADS, &["REJECT", ADS][..])
                };
                let actual: Vec<&str> = route.chain.iter().map(|name| name.as_ref()).collect();
                assert_eq!(
                    (route.payload.as_str(), route.target.as_str(), actual.as_slice()),
                    expected,
                    "{selected} {network:?} {host}"
                );
                checked += 1;
            }
        }
    }
    println!("PASS Concord ad selector REJECT -> PASS -> REJECT: {checked} TCP/UDP tunnel previews");
    checked
}
