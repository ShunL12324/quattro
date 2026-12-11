//! TLS between computers without a domain or a certificate authority: a host has a self-signed
//! certificate (made once, kept in `<home>/remote/`); a guest pins its SHA-256 fingerprint, learnt
//! from the join code check (crate::remote::code), and accepts no other.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme};
use sha2::{Digest, Sha256};

pub type Fingerprint = [u8; 32];

pub struct Identity {
    cert: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
    pub fingerprint: Fingerprint,
}

impl Identity {
    /// This computer's certificate as a host, made the first time it is needed.
    pub fn load_or_create(dir: &Path) -> Result<Self> {
        let (cert_file, key_file) = (dir.join("cert.der"), dir.join("key.der"));
        let (cert, key) = match (std::fs::read(&cert_file), std::fs::read(&key_file)) {
            (Ok(c), Ok(k)) => (c, k),
            _ => {
                let made = rcgen::generate_simple_self_signed(vec!["quattro.local".to_string()])
                    .context("making the remote-control certificate")?;
                let (c, k) = (made.cert.der().to_vec(), made.signing_key.serialize_der());
                std::fs::create_dir_all(dir)?;
                crate::auth::write_private(&key_file, &k)?;
                std::fs::write(&cert_file, &c)?;
                (c, k)
            }
        };
        Ok(Self {
            fingerprint: fingerprint(&cert),
            cert: CertificateDer::from(cert),
            key: PrivatePkcs8KeyDer::from(key),
        })
    }

    pub fn server_config(&self) -> Result<Arc<ServerConfig>> {
        let cfg = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(vec![self.cert.clone()], PrivateKeyDer::Pkcs8(self.key.clone_key()))?;
        Ok(Arc::new(cfg))
    }
}

pub fn fingerprint(der: &[u8]) -> Fingerprint {
    Sha256::digest(der).into()
}

pub fn hex(fp: &Fingerprint) -> String {
    fp.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(s: &str) -> Option<Fingerprint> {
    let mut out = [0u8; 32];
    if s.len() != 64 {
        return None;
    }
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(s.get(2 * i..2 * i + 2)?, 16).ok()?;
    }
    Some(out)
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::aws_lc_rs::default_provider())
}

/// Accepts the one certificate with this fingerprint (`None`: any, to read it for the code check);
/// the handshake signature is still verified against it.
#[derive(Debug)]
struct Pinned {
    want: Option<Fingerprint>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        match self.want {
            Some(want) if fingerprint(end_entity) != want => {
                Err(rustls::Error::General("not the certificate of the paired computer".into()))
            }
            _ => Ok(ServerCertVerified::assertion()),
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

fn client_config(want: Option<Fingerprint>) -> Result<ClientConfig> {
    let provider = provider();
    Ok(ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Pinned { want, provider }))
        .with_no_client_auth())
}

/// The fingerprint of the certificate the computer at `addr` (`ip:port`) shows.
pub async fn peer_fingerprint(addr: &str) -> Result<Fingerprint> {
    let connector = tokio_rustls::TlsConnector::from(Arc::new(client_config(None)?));
    let attempt = async {
        let tcp = tokio::net::TcpStream::connect(addr).await?;
        let tls = connector.connect(ServerName::try_from("quattro.local")?.to_owned(), tcp).await?;
        let cert =
            tls.get_ref().1.peer_certificates().and_then(|c| c.first()).ok_or_else(|| anyhow!("no certificate"))?;
        anyhow::Ok(fingerprint(cert))
    };
    tokio::time::timeout(Duration::from_secs(4), attempt).await.map_err(|_| anyhow!("{addr} did not answer"))?
}

/// An HTTPS client that talks only to the computer with this certificate.
pub fn pinned_client(fp: Fingerprint) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .tls_backend_preconfigured(client_config(Some(fp))?)
        .connect_timeout(Duration::from_secs(5))
        .build()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_round_trip() {
        let fp = fingerprint(b"x");
        assert_eq!(unhex(&hex(&fp)), Some(fp));
        assert_eq!(unhex("zz"), None);
    }
}
