use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    error::Error,
    io::Read,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tiny_http::{Method, Request, Response, Server};

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
const DB: &str = "/var/lib/asahi-diagnostics/reports.sqlite";
const ORIGIN: &str = "https://www.infinitecampus.courses";
const MAX_BYTES: usize = 8192;
const RETENTION: i64 = 48 * 3600;
const SCHEMA: &str = include_str!("../../../web/src/diagnostics/schema.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    id: String,
    events: Vec<Event>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    t: u32,
    k: String,
    v: String,
    n: u16,
    line: u32,
    col: u32,
}

fn valid_id(id: &str) -> bool {
    id.len() == 16
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn has(values: &Value, text: &str) -> bool {
    values
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v.as_str() == Some(text)))
}
fn valid(batch: &Batch, schema: &Value) -> bool {
    valid_id(&batch.id)
        && (1..=24).contains(&batch.events.len())
        && batch.events.iter().all(|e| {
            e.n > 0
                && e.line <= 10_000_000
                && e.col <= 10_000_000
                && (has(&schema["states"][&e.k], &e.v)
                    || has(&schema["levels"], &e.k) && has(&schema["messages"], &e.v))
        })
}
fn unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
}

struct Store {
    db: Connection,
    schema: Value,
    minute: Instant,
    requests: u32,
    reports: HashMap<String, u16>,
}
impl Store {
    fn ingest(&mut self, req: &mut Request) -> Result<u16> {
        if req.url() != "/api/diagnostics" || req.method() != &Method::Post {
            return Ok(404);
        }
        if header(req, "Origin") != Some(ORIGIN) {
            return Ok(403);
        }
        if header(req, "Content-Type").and_then(|s| s.split(';').next()) != Some("application/json")
        {
            return Ok(415);
        }
        if self.minute.elapsed() >= Duration::from_secs(60) {
            self.minute = Instant::now();
            self.requests = 0;
            self.reports.clear()
        }
        if self.requests >= 360 {
            return Ok(429);
        }
        self.requests += 1;
        let mut buf = Vec::new();
        req.as_reader()
            .take((MAX_BYTES + 1) as u64)
            .read_to_end(&mut buf)?;
        if buf.len() > MAX_BYTES {
            return Ok(413);
        }
        let batch = match serde_json::from_slice::<Batch>(&buf) {
            Ok(b) if valid(&b, &self.schema) => b,
            _ => return Ok(400),
        };
        let num = self.reports.entry(batch.id.clone()).or_default();
        if *num >= 40 {
            return Ok(429);
        }
        *num += 1;
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO batches(ts,id,events) VALUES(?1,?2,?3)",
            params![unix(), batch.id, serde_json::to_string(&batch.events)?],
        )?;
        // Bound disk usage even under continuous submissions. Each valid row is also size limited.
        tx.execute(
            "DELETE FROM batches WHERE seq <= (SELECT max(seq) FROM batches)-4096",
            [],
        )?;
        tx.commit()?;
        Ok(204)
    }
    fn prune(&self) -> Result<()> {
        self.db.execute(
            "DELETE FROM batches WHERE ts < ?1",
            [unix().saturating_sub(RETENTION)],
        )?;
        Ok(())
    }
}

fn main() -> Result<()> {
    if let Some(id) = std::env::args().nth(1) {
        if !valid_id(&id) {
            return Err("expected a report ID (16 lowercase hexadecimal characters)".into());
        }
        let db = Connection::open_with_flags(DB, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut q=db.prepare("SELECT datetime(ts,'unixepoch'),events FROM batches WHERE id=?1 AND ts>=?2 ORDER BY seq")?;
        let mut rows = q.query(params![id, unix().saturating_sub(RETENTION)])?;
        while let Some(r) = rows.next()? {
            println!("{} UTC {}", r.get::<_, String>(0)?, r.get::<_, String>(1)?)
        }
        return Ok(());
    }
    let db = Connection::open(DB)?;
    db.execute_batch("PRAGMA secure_delete=ON;CREATE TABLE IF NOT EXISTS batches(seq INTEGER PRIMARY KEY,ts INTEGER NOT NULL,id TEXT NOT NULL,events TEXT NOT NULL);CREATE INDEX IF NOT EXISTS reports ON batches(id)")?;
    let mut store = Store {
        db,
        schema: serde_json::from_str(SCHEMA)?,
        minute: Instant::now(),
        requests: 0,
        reports: HashMap::new(),
    };
    store.prune()?;
    let mut pruned = Instant::now();
    let server = Server::http("127.0.0.1:48736")?;
    loop {
        if pruned.elapsed() >= Duration::from_secs(60) {
            store.prune()?;
            pruned = Instant::now()
        }
        if let Some(mut r) = server.recv_timeout(Duration::from_secs(60))? {
            let status = store.ingest(&mut r).unwrap_or_else(|_| {
                eprintln!("diagnostics storage or request error");
                503
            });
            let _ = r.respond(Response::empty(status));
        }
    }
}
