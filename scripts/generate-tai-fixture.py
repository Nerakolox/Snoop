#!/usr/bin/env python3
"""用 Python 标准库生成 Tai 1.5 / 2.0 测试库。重建前请先移走原文件。"""

import os
import sqlite3
from contextlib import closing
from pathlib import Path


OUTPUT = Path(__file__).resolve().parents[1] / "test-data" / "tai-2020-12.db"

# 保留 Tai SQLiteBuilder 的列顺序、类型、默认值和原拼写（IsDirectoryMath、DataTime）。
SCHEMA = """
CREATE TABLE AppModels (
    ID INTEGER PRIMARY KEY, Name nvarchar NULL DEFAULT '', Alias nvarchar NULL DEFAULT '',
    Description nvarchar NULL DEFAULT '', File nvarchar NULL DEFAULT '', CategoryID int NULL DEFAULT 0,
    IconFile nvarchar NULL DEFAULT '', TotalTime int NULL DEFAULT 0
);
CREATE TABLE CategoryModels (
    ID INTEGER PRIMARY KEY, Name nvarchar NULL DEFAULT '', IconFile nvarchar NULL DEFAULT '',
    Color nvarchar NULL DEFAULT '', IsDirectoryMath INTEGER DEFAULT 0, Directories nvarchar NULL DEFAULT ''
);
CREATE TABLE DailyLogModels (
    ID INTEGER PRIMARY KEY, Date datetime NULL DEFAULT '', Time int NULL DEFAULT 0, AppModelID int NULL DEFAULT 0
);
CREATE TABLE HoursLogModels (
    ID INTEGER PRIMARY KEY, DataTime datetime NULL DEFAULT '', Time int NULL DEFAULT 0, AppModelID int NULL DEFAULT 0
);
CREATE TABLE WebBrowseLogModels (
    ID INTEGER PRIMARY KEY, UrlId int NULL DEFAULT 0, LogTime datetime NULL DEFAULT '',
    Duration int NULL DEFAULT 0, SiteId int NULL DEFAULT 0
);
CREATE TABLE WebSiteModels (
    ID INTEGER PRIMARY KEY, Title nvarchar NULL DEFAULT '', Domain nvarchar NULL DEFAULT '',
    Alias nvarchar NULL DEFAULT '', CategoryID int NULL DEFAULT 0, IconFile nvarchar NULL DEFAULT '',
    Duration int NULL DEFAULT 0
);
CREATE TABLE WebSiteCategoryModels (
    ID INTEGER PRIMARY KEY, Name nvarchar NULL DEFAULT '', IconFile nvarchar NULL DEFAULT '', Color nvarchar NULL DEFAULT ''
);
CREATE TABLE WebUrlModels (
    ID INTEGER PRIMARY KEY, Title nvarchar NULL DEFAULT '', Url nvarchar NULL DEFAULT '', IconFile nvarchar NULL DEFAULT ''
);

CREATE INDEX idx_daily_date_app ON DailyLogModels(Date, AppModelID);
CREATE INDEX idx_hours_time_app ON HoursLogModels(DataTime, AppModelID);
CREATE INDEX idx_hours_app ON HoursLogModels(AppModelID);
CREATE INDEX idx_daily_app ON DailyLogModels(AppModelID);
CREATE INDEX idx_app_name ON AppModels(Name);
CREATE INDEX idx_weblog_time ON WebBrowseLogModels(LogTime);
CREATE INDEX idx_weblog_site ON WebBrowseLogModels(SiteId);
CREATE INDEX idx_weblog_url_time ON WebBrowseLogModels(UrlId, LogTime);
CREATE INDEX idx_site_domain ON WebSiteModels(Domain);
CREATE INDEX idx_url_url ON WebUrlModels(Url);
CREATE INDEX idx_weblog_time_cover ON WebBrowseLogModels(LogTime, UrlId, SiteId, Duration);
CREATE INDEX idx_weblog_site_time ON WebBrowseLogModels(SiteId, LogTime, Duration, UrlId);
CREATE INDEX idx_hours_time_cover ON HoursLogModels(DataTime, AppModelID, Time);
CREATE INDEX idx_hours_app_time ON HoursLogModels(AppModelID, DataTime, Time);
CREATE INDEX idx_daily_date_cover ON DailyLogModels(Date, AppModelID, Time);
CREATE INDEX idx_daily_app_date ON DailyLogModels(AppModelID, Date, Time);
"""

CATEGORIES = [
    (1, "开发", "#3874CB"),
    (2, "办公", "#21865F"),
    (3, "沟通", "#D68C25"),
    (4, "浏览", "#42A7B7"),
    (5, "影音与游戏", "#965BC5"),
    (6, "系统工具", "#798391"),
]

# 进程名（不带 .exe）、自定义别名、文件描述、虚构的本地安装路径、分类。
APPS = [
    ("Code", "主力编辑器", "Visual Studio Code", r"C:\Users\Demo\AppData\Local\Programs\Microsoft VS Code\Code.exe", 1),
    ("powershell", "脚本终端", "Windows PowerShell", r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", 1),
    ("OUTLOOK", "工作邮箱", "Microsoft Outlook", r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE", 2),
    ("WINWORD", "", "Microsoft Word", r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE", 2),
    ("EXCEL", "", "Microsoft Excel", r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE", 2),
    ("Teams", "项目会议", "Microsoft Teams", r"C:\Users\Demo\AppData\Local\Microsoft\Teams\current\Teams.exe", 3),
    ("WeChat", "", "微信", r"C:\Program Files (x86)\Tencent\WeChat\WeChat.exe", 3),
    ("chrome", "查资料", "Google Chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe", 4),
    ("vlc", "家庭影院", "VLC media player", r"C:\Program Files\VideoLAN\VLC\vlc.exe", 5),
    ("Steam", "游戏库", "Steam Client Bootstrapper", r"C:\Program Files (x86)\Steam\steam.exe", 5),
    ("Terraria", "", "Terraria", r"C:\Program Files (x86)\Steam\steamapps\common\Terraria\Terraria.exe", 5),
    ("explorer", "", "Windows 资源管理器", r"C:\Windows\explorer.exe", 6),
]

# 2020 年 12 月：日 -> 本地小时 -> 各前台进程占用的秒数。离开电脑的时间不记账。
USAGE = {
    14: {  # 周一：周会、开发
        8: dict(OUTLOOK=623, WeChat=216, chrome=402),
        9: dict(Teams=1867, OUTLOOK=458, WINWORD=622, WeChat=139),
        10: dict(Code=1743, chrome=849, powershell=373, explorer=94),
        11: dict(Code=2006, powershell=487, chrome=515, Teams=157),
        12: dict(chrome=577, WeChat=281),
        13: dict(Code=1307, chrome=682, Teams=345, explorer=163),
        14: dict(Code=2341, powershell=624, chrome=461),
        15: dict(Teams=841, EXCEL=826, chrome=692, OUTLOOK=407),
        16: dict(Code=1722, chrome=816, powershell=552, WeChat=184),
        17: dict(WINWORD=936, OUTLOOK=519, Teams=368, explorer=132),
        20: dict(chrome=1452, WeChat=497, explorer=106),
    },
    15: {  # 周二：集中开发
        9: dict(OUTLOOK=457, Teams=590, Code=1178, chrome=481),
        10: dict(Code=2117, powershell=652, chrome=504, explorer=97),
        11: dict(Code=1508, powershell=822, chrome=423, WeChat=196),
        12: dict(WeChat=392, chrome=273),
        13: dict(chrome=882, Code=1322, powershell=276),
        14: dict(Code=2547, chrome=534, powershell=341),
        15: dict(Teams=1254, Code=936, chrome=527, OUTLOOK=228),
        16: dict(Code=1951, powershell=715, chrome=496, explorer=156),
        17: dict(Code=1373, Teams=571, OUTLOOK=633, WeChat=237),
        18: dict(powershell=318, Code=615, explorer=84),
        21: dict(vlc=2031, chrome=482, WeChat=366),
        22: dict(vlc=1007, WeChat=249),
    },
    16: {  # 周三：报表、评审
        8: dict(OUTLOOK=428, EXCEL=682, explorer=123),
        9: dict(EXCEL=1762, Teams=718, OUTLOOK=252, chrome=376),
        10: dict(Teams=2154, WINWORD=569, EXCEL=417),
        11: dict(WINWORD=1249, chrome=825, OUTLOOK=392, WeChat=214),
        13: dict(Teams=406, chrome=514, Code=1106),
        14: dict(Code=1796, powershell=553, chrome=752, explorer=115),
        15: dict(Code=1148, Teams=1247, WeChat=239, OUTLOOK=186),
        16: dict(EXCEL=1514, WINWORD=925, chrome=487, explorer=161),
        17: dict(OUTLOOK=865, WINWORD=698, Teams=459),
        19: dict(chrome=729, WeChat=449),
    },
    17: {  # 周四：联调、整理文档
        9: dict(OUTLOOK=525, Teams=892, chrome=597, Code=783),
        10: dict(Code=1842, powershell=948, chrome=536),
        11: dict(Teams=912, Code=1136, powershell=623, explorer=195),
        12: dict(chrome=716, WeChat=323),
        13: dict(Code=1623, chrome=608, powershell=349),
        14: dict(Code=1986, powershell=827, Teams=572),
        15: dict(chrome=1206, Code=914, WINWORD=698, WeChat=178),
        16: dict(WINWORD=1634, chrome=813, Teams=392, explorer=137),
        17: dict(Code=1182, powershell=584, OUTLOOK=713, Teams=356),
        18: dict(OUTLOOK=328, WeChat=204, explorer=83),
        21: dict(Steam=484, Terraria=2126, WeChat=211),
        22: dict(Terraria=1278, Steam=109),
    },
    18: {  # 周五：周报、晚间观影
        8: dict(chrome=361, OUTLOOK=529, WeChat=168),
        9: dict(Teams=831, Code=1328, chrome=615, powershell=227),
        10: dict(Code=1863, chrome=705, powershell=537, explorer=127),
        11: dict(EXCEL=1308, WINWORD=703, OUTLOOK=341, Teams=379),
        13: dict(WINWORD=1006, EXCEL=562, chrome=494, explorer=146),
        14: dict(Teams=1935, WINWORD=687, OUTLOOK=354),
        15: dict(Code=1264, powershell=416, chrome=633, WeChat=224),
        16: dict(WINWORD=941, OUTLOOK=643, Teams=518, explorer=167),
        17: dict(OUTLOOK=318, WeChat=239, chrome=411),
        22: dict(chrome=937, WeChat=475),
        # 同一段 VLC 播放 23:36:18 至次日 00:26:57，在本地零点拆分。
        23: dict(chrome=1447, explorer=163, WeChat=314, vlc=23 * 60 + 42),
    },
    19: {  # 周六：接上周五的播放，白天以游戏为主
        0: dict(vlc=26 * 60 + 57, WeChat=245, explorer=72),
        10: dict(chrome=1053, WeChat=694, explorer=185),
        11: dict(Steam=425, Terraria=2273, chrome=396),
        12: dict(Terraria=809, Steam=163, WeChat=285),
        15: dict(Terraria=2574, Steam=183, chrome=357),
        16: dict(Terraria=1997, WeChat=421, chrome=483),
        20: dict(chrome=1507, WeChat=588, explorer=139),
        21: dict(vlc=2467, chrome=512, WeChat=172),
        22: dict(vlc=1381, explorer=98, WeChat=213),
    },
    20: {  # 周日：个人项目、整理文件
        10: dict(chrome=926, WeChat=356),
        11: dict(Code=1264, chrome=1128, powershell=389),
        14: dict(explorer=514, EXCEL=873, chrome=637),
        16: dict(Steam=326, Terraria=1834, WeChat=209),
        17: dict(Terraria=1095, Steam=138, chrome=557),
        20: dict(chrome=1267, vlc=1156, WeChat=362),
        21: dict(vlc=801, WeChat=471, explorer=134),
    },
}


def populate(db):
    db.executescript(SCHEMA)
    db.executemany("INSERT INTO CategoryModels (ID, Name, Color, Directories) VALUES (?, ?, ?, '[]')", CATEGORIES)
    db.executemany("INSERT INTO AppModels (Name, Alias, Description, File, CategoryID) VALUES (?, ?, ?, ?, ?)", APPS)
    app_ids = dict(db.execute("SELECT Name, ID FROM AppModels"))
    for day, hours in USAGE.items():
        for hour, usage in hours.items():
            stamp = f"2020-12-{day:02} {hour:02}:00:00"
            if len(usage) < 2 or min(usage.values()) <= 0 or sum(usage.values()) > 3600:
                raise ValueError(f"不合理的小时记录：{stamp} {usage}")
            db.executemany(
                "INSERT INTO HoursLogModels (DataTime, Time, AppModelID) VALUES (?, ?, ?)",
                [(stamp, seconds, app_ids[name]) for name, seconds in usage.items()],
            )

    # 从同一份小时数据汇总，日期只截本地日历日，不做时区转换。
    db.executescript("""
        INSERT INTO DailyLogModels (Date, Time, AppModelID)
        SELECT substr(DataTime, 1, 10) || ' 00:00:00', SUM(Time), AppModelID
        FROM HoursLogModels GROUP BY 1, AppModelID ORDER BY 1, AppModelID;

        UPDATE AppModels SET TotalTime = (
            SELECT COALESCE(SUM(Time), 0) FROM DailyLogModels WHERE AppModelID = AppModels.ID
        );
    """)


def main():
    OUTPUT.parent.mkdir(exist_ok=True)
    for suffix in ("", "-wal", "-shm", "-journal"):
        if os.path.lexists(str(OUTPUT) + suffix):
            raise SystemExit(f"已存在，拒绝覆盖：{OUTPUT}{suffix}")

    with closing(sqlite3.connect(":memory:")) as db:
        populate(db)
        # 排他创建，避免检查后出现的文件被覆盖；只写一个可直接复制的普通 SQLite 文件。
        OUTPUT.touch(exist_ok=False)
        with closing(sqlite3.connect(OUTPUT)) as dest:
            dest.execute("PRAGMA journal_mode = MEMORY")
            db.backup(dest)
            if dest.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise RuntimeError("SQLite 完整性检查失败")
            print(OUTPUT)
            for row in dest.execute("SELECT Date, COUNT(*), SUM(Time) FROM DailyLogModels GROUP BY Date ORDER BY Date"):
                print(f"{row[0][:10]}  {row[1]} 个应用  {row[2]} 秒")


if __name__ == "__main__":
    main()
