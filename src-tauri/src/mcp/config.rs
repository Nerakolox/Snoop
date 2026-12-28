use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, io::Write, path::Path};
use subtle::ConstantTimeEq;

pub type Scopes = BTreeSet<String>;
pub const APPS: &str = "apps:read";
pub const TIMELINE: &str = "timeline:read";
pub const INPUT: &str = "input:read";
pub const KEYS: &str = "keys:read";
pub const REPORTS: &str = "reports:read";
pub const NARRATIVE: &str = "reports:narrative";
pub const WEB: &str = "websites:read";
const ALL: [&str; 7] = [APPS, TIMELINE, INPUT, KEYS, REPORTS, NARRATIVE, WEB];

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub enabled: bool,
    pub port: u16,
    pub global_scopes: Scopes,
    pub remote: Remote,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Remote {
    pub enabled: bool,
    pub allowed_hosts: Vec<String>,
    pub rate_limit_rpm: u32,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 47821,
            global_scopes: [APPS.into(), TIMELINE.into()].into(),
            remote: Remote {
                enabled: false,
                allowed_hosts: vec![],
                rate_limit_rpm: 60,
            },
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Client {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub token_prefix: String,
    pub scopes: Scopes,
    pub created_at_ms: i64,
    pub expires_at_ms: Option<i64>,
    pub revoked_at_ms: Option<i64>,
    pub last_used_at_ms: Option<i64>,
    pub last_tool: Option<String>,
    pub request_count: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Credential {
    #[serde(flatten)]
    pub client: Client,
    token_hash: String,
    #[serde(skip)]
    pub revision: u64,
}
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Config {
    #[serde(flatten)]
    pub policy: Policy,
    pub clients: Vec<Credential>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Configure {
        policy: Policy,
    },
    Create {
        name: String,
        scopes: Scopes,
        days: Option<u8>,
    },
    Edit {
        id: String,
        scopes: Scopes,
        enabled: bool,
    },
    Rotate {
        id: String,
        days: Option<u8>,
    },
    Revoke {
        id: String,
    },
}
fn random() -> Result<String, String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|_| "random")?;
    Ok(hex::encode(b))
}
pub fn digest(token: &str) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(token)))
}

fn expires(days: Option<u8>, remote: bool, now: i64) -> Result<Option<i64>, String> {
    match days {
        Some(d @ (30 | 90)) => Ok(Some(now + i64::from(d) * 86400000)),
        None if !remote => Ok(None),
        _ => Err("expiry".into()),
    }
}
impl Config {
    pub fn validate(&self) -> Result<(), String> {
        let p = &self.policy;
        let r = &p.remote;
        if p.port == 0
            || !(1..=6000).contains(&r.rate_limit_rpm)
            || (r.enabled && r.allowed_hosts.is_empty())
            || r.allowed_hosts.len() > 32
            || r.allowed_hosts.iter().any(|h| {
                h.is_empty()
                    || h.len() > 255
                    || h.contains(['@', '*', '/', '?', '#'])
                    || h.parse::<axum::http::uri::Authority>()
                        .map_or(true, |a| a.host().is_empty() || a.as_str() != h)
            })
        {
            return Err("address".into());
        }
        for scopes in
            std::iter::once(&p.global_scopes).chain(self.clients.iter().map(|x| &x.client.scopes))
        {
            if scopes.iter().any(|s| !ALL.contains(&s.as_str()))
                || (scopes.contains(NARRATIVE) && !scopes.contains(REPORTS))
            {
                return Err("scopes".into());
            }
        }
        Ok(())
    }
    pub fn load(path: &Path) -> Result<Self, String> {
        let data = match std::fs::read(path) {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err("config".into()),
        };
        let c: Self = serde_json::from_slice(&data).map_err(|_| "config")?;
        c.validate()?;
        Ok(c)
    }
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        tmp.write_all(&serde_json::to_vec_pretty(self)?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(path)?;
        Ok(())
    }
    fn find(&mut self, id: &str) -> Result<&mut Credential, String> {
        self.clients
            .iter_mut()
            .find(|x| x.client.id == id && x.client.revoked_at_ms.is_none())
            .ok_or_else(|| "client".into())
    }
    pub fn change(&mut self, action: Action, now: i64) -> Result<Option<String>, String> {
        let remote = self.policy.remote.enabled;
        let mut issued = None;
        match action {
            Action::Configure { policy } => self.policy = policy,
            Action::Create { name, scopes, days } => {
                let name = name.trim();
                if name.is_empty()
                    || name.chars().count() > 64
                    || name.contains("snoop_mc_")
                    || name.chars().any(char::is_control)
                {
                    return Err("client".into());
                }
                let token = format!("snoop_mc_{}", random()?);
                self.clients.push(Credential {
                    token_hash: digest(&token),
                    revision: 0,
                    client: Client {
                        id: format!("cli_{}", &random()?[..24]),
                        name: name.into(),
                        scopes,
                        enabled: true,
                        created_at_ms: now,
                        token_prefix: token[..13].into(),
                        expires_at_ms: expires(days, remote, now)?,
                        revoked_at_ms: None,
                        last_used_at_ms: None,
                        last_tool: None,
                        request_count: 0,
                    },
                });
                issued = Some(token);
            }
            Action::Rotate { id, days } => {
                let c = self.find(&id)?;
                let token = format!("snoop_mc_{}", random()?);
                c.revision += 1;
                c.token_hash = digest(&token);
                c.client.token_prefix = token[..13].into();
                c.client.expires_at_ms = expires(days, remote, now)?;
                issued = Some(token)
            }
            Action::Edit {
                id,
                scopes,
                enabled,
            } => {
                let credential = self.find(&id)?;
                credential.revision += 1;
                let c = &mut credential.client;
                c.scopes = scopes;
                c.enabled = enabled;
            }
            Action::Revoke { id } => {
                let c = self.find(&id)?;
                c.client.enabled = false;
                c.client.revoked_at_ms = Some(now);
                c.token_hash.clear();
            }
        }
        self.validate()?;
        Ok(issued)
    }
    pub fn authenticate(&self, hash: &str, now: i64) -> Option<(&Client, Scopes)> {
        let mut found = None;
        for credential in &self.clients {
            let c = &credential.client;
            if bool::from(credential.token_hash.as_bytes().ct_eq(hash.as_bytes()))
                && c.enabled
                && c.revoked_at_ms.is_none()
                && c.expires_at_ms
                    .map_or(!self.policy.remote.enabled, |v| v > now)
            {
                found = Some((
                    c,
                    c.scopes
                        .intersection(&self.policy.global_scopes)
                        .cloned()
                        .collect(),
                ))
            }
        }
        found
    }
}
