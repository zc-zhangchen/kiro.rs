//! 状态文件的安全读写：原子写入，以及读不出来的文件先隔离备份、再从空状态继续。

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn file_name_of(path: &Path) -> std::io::Result<&std::ffi::OsStr> {
    path.file_name().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("路径没有文件名: {}", path.display()),
        )
    })
}

/// 原子写入：先写同目录临时文件并 fsync，再 rename 覆盖目标。
///
/// 写到一半崩溃、断电或磁盘写满时，目标文件要么是旧内容、要么是完整的新内容，
/// 不会留下半截文件。Unix 下临时文件以 `0o600` 创建，若目标文件已存在则继承原文件权限
/// （防止 `0600` 的 `config.json` 保存后退化为 `0644`）。临时文件名带进程号和序号，
/// 并发写同一文件不会共用临时文件（最终内容以最后一次 rename 为准）。失败时清理临时文件。
pub fn write_atomic(path: &Path, contents: impl AsRef<[u8]>) -> std::io::Result<()> {
    let mut tmp_name = file_name_of(path)?.to_os_string();
    tmp_name.push(format!(
        ".{}.{}.tmp",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = path.with_file_name(tmp_name);
    let existing_permissions = std::fs::metadata(path).ok().map(|m| m.permissions());

    let result = (|| {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp)?;
        file.write_all(contents.as_ref())?;
        #[cfg(unix)]
        if let Some(perms) = existing_permissions {
            file.set_permissions(perms)?;
        }
        #[cfg(not(unix))]
        let _ = existing_permissions;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// 把读不出来的状态文件改名为 `<文件名>.corrupt-<时间戳>`，返回备份路径。
/// 同一秒内多次隔离时追加序号，不覆盖已有备份。
pub fn quarantine_corrupt_file(path: &Path) -> std::io::Result<PathBuf> {
    let file_name = file_name_of(path)?.to_string_lossy().into_owned();
    let stamp = chrono::Local::now().format("%Y%m%d%H%M%S");
    let mut backup = path.with_file_name(format!("{file_name}.corrupt-{stamp}"));
    let mut seq = 1;
    while backup.exists() {
        backup = path.with_file_name(format!("{file_name}.corrupt-{stamp}-{seq}"));
        seq += 1;
    }
    std::fs::rename(path, &backup)?;
    Ok(backup)
}

/// 判断加载错误是否属于「文件内容损坏」（JSON 解析失败或非 UTF-8 乱码），
/// 而非权限不足（`PermissionDenied`）等底层 I/O 错误。
fn is_corrupt_data_error(error: &anyhow::Error) -> bool {
    for cause in error.chain() {
        if cause.is::<serde_json::Error>() {
            return true;
        }
        if let Some(io_err) = cause.downcast_ref::<std::io::Error>() {
            return io_err.kind() == std::io::ErrorKind::InvalidData;
        }
    }
    false
}

/// 加载状态文件；内容损坏（JSON 解析失败或非 UTF-8）时先把原文件隔离备份，再在原路径上从空状态继续。
///
/// - 加载成功，或损坏文件隔离后重新加载成功：返回 `Some`，调用方可以照常绑定原路径保存。
/// - 权限不足等非损坏类 I/O 错误，或隔离失败 / 隔离后仍加载失败：返回 `None`。
///   调用方应退回到**不绑定文件**的空状态，避免后续保存移走或覆盖完好的原文件。
///
/// 失败均会打 error 日志，写明原因、原文件和备份位置。
pub fn load_or_quarantine<T>(
    path: &Path,
    what: &str,
    load: impl Fn(&Path) -> anyhow::Result<T>,
) -> Option<T> {
    let error = match load(path) {
        Ok(value) => return Some(value),
        Err(error) => error,
    };
    if !is_corrupt_data_error(&error) {
        tracing::error!(
            "{what}文件 {} 读取失败（{error:#}）；保留原文件不动，本次运行不会写回该文件",
            path.display()
        );
        return None;
    }
    match quarantine_corrupt_file(path) {
        Ok(backup) => match load(path) {
            Ok(value) => {
                tracing::error!(
                    "{what}文件 {} 读取失败（{error:#}），原文件已备份为 {}，本次从空状态启动；\
                     修复备份后替换回原路径并重启即可恢复",
                    path.display(),
                    backup.display()
                );
                Some(value)
            }
            Err(reload_error) => {
                tracing::error!(
                    "{what}文件 {} 读取失败（{error:#}），已备份为 {}，但重新初始化仍失败（{reload_error:#}）；\
                     本次运行不会写回该文件",
                    path.display(),
                    backup.display()
                );
                None
            }
        },
        Err(backup_error) => {
            tracing::error!(
                "{what}文件 {} 读取失败（{error:#}），且无法备份（{backup_error}）；\
                 本次运行不会写回该文件，避免覆盖原数据",
                path.display()
            );
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn write_atomic_replaces_content_without_leaving_temp_files() {
        let dir = temp_dir("write-atomic");
        let path = dir.join("state.json");
        write_atomic(&path, "first").unwrap();
        write_atomic(&path, "second").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "second");
        assert_eq!(file_names(&dir), vec!["state.json".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn write_atomic_failure_keeps_old_content() {
        // 目标是已存在的目录：rename 失败，原内容不受影响，也不残留临时文件
        let dir = temp_dir("write-atomic-fail");
        let target = dir.join("busy");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("inner"), "keep").unwrap();
        assert!(write_atomic(&target, "new").is_err());
        assert_eq!(
            std::fs::read_to_string(target.join("inner")).unwrap(),
            "keep"
        );
        assert_eq!(file_names(&dir), vec!["busy".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quarantine_moves_file_and_never_overwrites_a_backup() {
        let dir = temp_dir("quarantine");
        let path = dir.join("keys.json");
        std::fs::write(&path, "broken-1").unwrap();
        let first = quarantine_corrupt_file(&path).unwrap();
        std::fs::write(&path, "broken-2").unwrap();
        let second = quarantine_corrupt_file(&path).unwrap();

        assert!(!path.exists());
        assert_ne!(first, second);
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "broken-1");
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "broken-2");
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn load_numbers(path: &Path) -> anyhow::Result<Vec<u32>> {
        if !path.exists() {
            return Ok(Vec::new());
        }
        Ok(serde_json::from_str(&std::fs::read_to_string(path)?)?)
    }

    #[test]
    fn load_or_quarantine_backs_up_corrupt_file_and_starts_empty() {
        let dir = temp_dir("load-quarantine");
        let path = dir.join("state.json");

        std::fs::write(&path, "[1,2,3]").unwrap();
        assert_eq!(
            load_or_quarantine(&path, "测试", load_numbers),
            Some(vec![1, 2, 3])
        );

        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(
            load_or_quarantine(&path, "测试", load_numbers),
            Some(Vec::new())
        );
        assert!(!path.exists(), "坏文件已移走，原路径可以安全写入");
        let backups: Vec<String> = file_names(&dir)
            .into_iter()
            .filter(|name| name.starts_with("state.json.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read_to_string(dir.join(&backups[0])).unwrap(),
            "{not json",
            "备份保留原内容"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn load_or_quarantine_returns_none_when_backup_is_impossible() {
        // 损坏错误但原文件已不存在（无法改名备份）：返回 None，调用方不绑定路径
        let dir = temp_dir("load-quarantine-none");
        let path = dir.join("missing.json");
        let result: Option<Vec<u32>> = load_or_quarantine(&path, "测试", |_| {
            Err(serde_json::from_str::<Vec<u32>>("broken").unwrap_err().into())
        });
        assert_eq!(result, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn load_or_quarantine_keeps_intact_file_on_permission_or_io_error() {
        let dir = temp_dir("load-quarantine-perm");
        let path = dir.join("state.json");
        std::fs::write(&path, "[1,2,3]").unwrap();

        let result: Option<Vec<u32>> = load_or_quarantine(&path, "测试", |_| {
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied").into())
        });
        assert_eq!(result, None, "权限错误应返回 None，不绑定写回路径");
        assert!(path.exists(), "完好原文件不得被改名移走");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[1,2,3]");
        assert_eq!(file_names(&dir), vec!["state.json".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn write_atomic_defaults_to_0600_and_preserves_existing_mode() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("write-atomic-mode");
        let path = dir.join("config.json");

        write_atomic(&path, "{}").unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );

        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        write_atomic(&path, "{\"a\":1}").unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
