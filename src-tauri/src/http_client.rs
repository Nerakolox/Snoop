use std::sync::OnceLock;

use reqwest::Client;

static CLIENT: OnceLock<Client> = OnceLock::new();

pub(crate) fn client() -> reqwest::Result<&'static Client> {
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }

    let client = Client::builder().build()?;
    Ok(CLIENT.get_or_init(|| client))
}
