//! Copied into the pinned CVR profile-script crate as an example by check.sh.
//! Use its public API, not a hand-written JavaScript wrapper or alternate JSON bridge.
use clash_verge_profile_script::{MainDeclaration, execute, validate};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};

fn main() {
    let args: Vec<String> = env::args().collect();
    assert_eq!(args.len(), 3, "expected repository root and evidence directory");
    let root = PathBuf::from(&args[1]);
    let work = PathBuf::from(&args[2]);
    let bundle: Value = serde_json::from_slice(&fs::read(work.join("cases.json")).unwrap()).unwrap();
    let script = fs::read_to_string(root.join(bundle["script"].as_str().unwrap())).unwrap();
    assert_eq!(validate(&script).unwrap(), MainDeclaration::Present);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_time()
        .build()
        .unwrap();

    // Prove that a thrown script really fails and that logs survive the host error path.
    let (failed, retained) = runtime.block_on(execute(
        "function main() { console.error('sentinel'); throw Error('expected'); }".into(),
        json!({}),
        "host-ci.example".into(),
    ));
    assert!(failed.is_err(), "CVR error control unexpectedly returned a config");
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0].0.as_str(), "error");
    assert_eq!(retained[0].1.as_str(), "\"sentinel\"");

    let mut actual = Vec::new();
    for case in bundle["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (result, logs) = runtime.block_on(execute(
            script.clone().into(),
            case["input"].clone(),
            "host-ci\\'example\nprofile".into(),
        ));
        let mapping = result.unwrap_or_else(|err| panic!("CVR {name}: {err}; logs: {logs:?}"));
        // Capture order BEFORE our output serialization can reorder any JSON map.
        let dns_key = serde_yaml_ng::Value::String("dns".into());
        let policy_key = serde_yaml_ng::Value::String("nameserver-policy".into());
        let policy = mapping.get(&dns_key).unwrap().as_mapping().unwrap()
            .get(&policy_key).unwrap().as_mapping().unwrap();
        let policy_keys: Vec<String> = policy.keys().map(|key| key.as_str().unwrap().to_string()).collect();
        // CVR's actual serde_json -> serde_yaml_ng::Mapping -> JSON boundary is observable here.
        actual.push(json!({"name": name, "config": mapping, "logs": logs, "policy_keys": policy_keys}));
        println!("CVR executed {name} through its original Boa host");
    }
    fs::write(work.join("actual.json"), serde_json::to_vec_pretty(&actual).unwrap()).unwrap();
}
