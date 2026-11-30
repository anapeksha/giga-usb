//! Plaintext credential journal. Proposed NOR allocation: 0x240000..0x242000.
//! Erased bytes are not allocation consent; provisioning must independently verify
//! this range before deployment. Unknown occupied banks are never erased.
use crate::dashboard::crc32;
use heapless::String;
use serde::Deserialize;

pub const ORIGIN: u32 = 0x240000;
pub const BANK_SIZE: usize = 4096;
pub const RECORD_SIZE: usize = 128;
const MAGIC: &[u8; 8] = b"GIGAWF01";

// Deliberately no Debug or Serialize: passwords must not enter diagnostics.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Credentials {
    pub ssid: String<32>,
    pub password: String<63>,
}
impl Credentials {
    pub fn valid(&self) -> bool {
        !self.ssid.is_empty()
            && (self.password.is_empty()
                || ((8..=63).contains(&self.password.len()) && self.password.is_ascii()))
    }
}

#[derive(Clone)]
pub struct Record {
    pub generation: u32,
    pub credentials: Option<Credentials>,
}

pub fn encode(record: &Record) -> [u8; RECORD_SIZE] {
    let mut bytes = [0; RECORD_SIZE];
    bytes[..8].copy_from_slice(MAGIC);
    bytes[8..12].copy_from_slice(&record.generation.to_le_bytes());
    if let Some(c) = &record.credentials {
        bytes[12] = 1;
        bytes[13] = c.ssid.len() as u8;
        bytes[14] = c.password.len() as u8;
        bytes[16..16 + c.ssid.len()].copy_from_slice(c.ssid.as_bytes());
        bytes[48..48 + c.password.len()].copy_from_slice(c.password.as_bytes());
    }
    let crc = !crc32(!0, &bytes[..120]);
    bytes[120..124].copy_from_slice(&crc.to_le_bytes());
    bytes[124..].copy_from_slice(b"DONE");
    bytes
}

pub fn decode(bytes: &[u8; RECORD_SIZE]) -> Option<Record> {
    if &bytes[..8] != MAGIC
        || &bytes[124..] != b"DONE"
        || bytes[120..124] != (!crc32(!0, &bytes[..120])).to_le_bytes()
        || bytes[15] != 0
        || bytes[111..120] != [0; 9]
    {
        return None;
    }
    let credentials = match bytes[12] {
        0 if bytes[13..120].iter().all(|b| *b == 0) => None,
        1 => {
            let s = usize::from(bytes[13]);
            let p = usize::from(bytes[14]);
            if s > 32
                || p > 63
                || bytes[16 + s..48].iter().any(|b| *b != 0)
                || bytes[48 + p..111].iter().any(|b| *b != 0)
            {
                return None;
            }
            let c = Credentials {
                ssid: String::try_from(core::str::from_utf8(&bytes[16..16 + s]).ok()?).ok()?,
                password: String::try_from(core::str::from_utf8(&bytes[48..48 + p]).ok()?).ok()?,
            };
            if !c.valid() {
                return None;
            }
            Some(c)
        }
        _ => return None,
    };
    Some(Record {
        generation: u32::from_le_bytes(bytes[8..12].try_into().ok()?),
        credentials,
    })
}

pub struct Snapshot {
    pub records: [Option<Record>; 2],
    pub reusable: [bool; 2],
}
impl Snapshot {
    pub fn inspect(banks: &[[u8; BANK_SIZE]; 2]) -> Self {
        let records = core::array::from_fn(|i| {
            if banks[i][RECORD_SIZE..].iter().any(|b| *b != 0xff) {
                return None;
            }
            decode(banks[i][..RECORD_SIZE].try_into().unwrap())
        });
        let reusable =
            core::array::from_fn(|i| records[i].is_some() || banks[i].iter().all(|b| *b == 0xff));
        Self { records, reusable }
    }
    pub fn latest(&self) -> Result<Option<usize>, &'static str> {
        match (&self.records[0], &self.records[1]) {
            (None, None) => Ok(None),
            (Some(_), None) => Ok(Some(0)),
            (None, Some(_)) => Ok(Some(1)),
            (Some(a), Some(b)) if a.generation != b.generation => {
                Ok(Some(usize::from(b.generation > a.generation)))
            }
            _ => Err("ambiguous credentials"),
        }
    }
    pub fn boot_credentials(&self) -> Option<Credentials> {
        if !self.reusable.iter().all(|bank| *bank) {
            return None;
        }
        let i = self.latest().ok()??;
        self.records[i].as_ref()?.credentials.clone()
    }
    pub fn plan(
        &self,
        credentials: Option<Credentials>,
    ) -> Result<Option<(usize, Record)>, &'static str> {
        if !self.reusable.iter().all(|b| *b) {
            return Err("unknown/torn credential bank");
        }
        let latest = self.latest()?;
        if latest.is_some_and(|i| self.records[i].as_ref().unwrap().credentials == credentials) {
            return Ok(None);
        }
        let generation = match latest {
            Some(i) => self.records[i]
                .as_ref()
                .unwrap()
                .generation
                .checked_add(1)
                .ok_or("credential counter exhausted")?,
            None => 1,
        };
        Ok(Some((
            latest.map_or(0, |i| 1 - i),
            Record {
                generation,
                credentials,
            },
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn credentials() -> Credentials {
        Credentials {
            ssid: String::try_from("test").unwrap(),
            password: String::try_from("password").unwrap(),
        }
    }
    #[test]
    fn validation_and_roundtrip() {
        let mut c = credentials();
        assert!(c.valid());
        c.password.clear();
        assert!(c.valid());
        c.password.push_str("short").unwrap();
        assert!(!c.valid());
        c.password.clear();
        c.password.push_str("abcdefghé").unwrap();
        assert!(!c.valid());
        let r = Record {
            generation: 1,
            credentials: Some(credentials()),
        };
        assert!(decode(&encode(&r)).unwrap().credentials == r.credentials);
        assert!(
            decode(&encode(&Record {
                generation: 2,
                credentials: None
            }))
            .unwrap()
            .credentials
            .is_none()
        );
    }
    #[test]
    fn every_torn_program_preserves_old_record_and_refuses_unknown_erase() {
        let old = Record {
            generation: 1,
            credentials: Some(credentials()),
        };
        let new = encode(&Record {
            generation: 2,
            credentials: None,
        });
        for cut in 0..=RECORD_SIZE {
            let mut banks = [[0xff; BANK_SIZE]; 2];
            banks[0][..RECORD_SIZE].copy_from_slice(&encode(&old));
            banks[1][..cut].copy_from_slice(&new[..cut]);
            let s = Snapshot::inspect(&banks);
            let i = s.latest().unwrap().unwrap();
            assert_eq!(i, usize::from(cut == RECORD_SIZE));
            if cut > 0 && cut < RECORD_SIZE {
                assert!(s.plan(None).is_err());
                assert!(s.boot_credentials().is_none());
            }
        }
    }
    #[test]
    fn no_op_tombstone_crc_and_foreign_data() {
        let mut banks = [[0xff; BANK_SIZE]; 2];
        banks[0][..RECORD_SIZE].copy_from_slice(&encode(&Record {
            generation: 1,
            credentials: Some(credentials()),
        }));
        assert!(
            Snapshot::inspect(&banks)
                .plan(Some(credentials()))
                .unwrap()
                .is_none()
        );
        let (i, r) = Snapshot::inspect(&banks).plan(None).unwrap().unwrap();
        assert_eq!(i, 1);
        assert_eq!(r.generation, 2);
        banks[1][..RECORD_SIZE].copy_from_slice(&encode(&r));
        assert!(
            Snapshot::inspect(&banks).records[1]
                .as_ref()
                .unwrap()
                .credentials
                .is_none()
        );
        banks[1][17] ^= 1;
        assert!(Snapshot::inspect(&banks).plan(None).is_err());
        banks[1] = [0xff; BANK_SIZE];
        banks[1][4095] = 0;
        assert!(Snapshot::inspect(&banks).plan(None).is_err());
    }
    #[test]
    fn boot_selection_rejects_corrupt_forget_and_foreign_bank() {
        let mut banks = [[0xff; BANK_SIZE]; 2];
        banks[0][..RECORD_SIZE].copy_from_slice(&encode(&Record {
            generation: 1,
            credentials: Some(credentials()),
        }));
        assert!(Snapshot::inspect(&banks).boot_credentials() == Some(credentials()));

        banks[1][..RECORD_SIZE].copy_from_slice(&encode(&Record {
            generation: 2,
            credentials: None,
        }));
        assert!(Snapshot::inspect(&banks).boot_credentials().is_none());

        banks[1][120] ^= 1;
        let before = banks;
        let snapshot = Snapshot::inspect(&banks);
        assert_eq!(snapshot.latest().unwrap(), Some(0));
        assert!(snapshot.records[0].as_ref().unwrap().credentials == Some(credentials()));
        assert!(snapshot.boot_credentials().is_none());
        assert!(snapshot.plan(None).is_err());
        assert!(banks == before);

        banks[1] = [0xff; BANK_SIZE];
        banks[1][BANK_SIZE - 1] = 0;
        let snapshot = Snapshot::inspect(&banks);
        assert!(snapshot.boot_credentials().is_none());
        assert!(snapshot.plan(None).is_err());
        assert!(snapshot.records[0].as_ref().unwrap().credentials == Some(credentials()));
    }

    #[test]
    fn boot_selection_rejects_ambiguous_generations() {
        let mut banks = [[0xff; BANK_SIZE]; 2];
        let record = encode(&Record {
            generation: 1,
            credentials: Some(credentials()),
        });
        for bank in &mut banks {
            bank[..RECORD_SIZE].copy_from_slice(&record);
        }
        let snapshot = Snapshot::inspect(&banks);
        assert!(snapshot.reusable.iter().all(|bank| *bank));
        assert!(snapshot.latest().is_err());
        assert!(snapshot.boot_credentials().is_none());
    }

    #[test]
    fn every_torn_erase_of_inactive_bank_retains_newest() {
        let mut banks = [[0xff; BANK_SIZE]; 2];
        banks[0][..128].copy_from_slice(&encode(&Record {
            generation: 1,
            credentials: Some(credentials()),
        }));
        banks[1][..128].copy_from_slice(&encode(&Record {
            generation: 2,
            credentials: None,
        }));
        for cut in 0..=BANK_SIZE {
            let mut torn = banks;
            torn[0][..cut].fill(0xff);
            assert_eq!(Snapshot::inspect(&torn).latest().unwrap(), Some(1));
        }
    }
}
