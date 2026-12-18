"""Rule-based IIHS folder classifier for project, year, month, and city metadata."""

from __future__ import annotations

import re

# Leading YYMMDD / YYMMXX / YYMMDD-YYMMDD date prefixes such as 191120_TESF, 250825_UrbanLens,
# 0908XX_Campus, 250813-250814 Board Meet
_LEADING_YYMMDD_RE = re.compile(
    r"^\s*[_\-\s]*(\d{2})(0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]|XX|xx)(?=$|[^0-9])"
)
# Leading YYXXXX prefixes such as 10XXXX_Interviews -> 2010
_LEADING_YYXXXX_RE = re.compile(
    r"^\s*[_\-\s]*(\d{2})(?:XXXX|xxxx)(?=$|[^0-9])"
)
# Explicit 4-digit year between 2008 and 2030 (including YYYY_MM_DD, YYYY-MM-DD, YYYY-YY, YYYYMMDD)
_EXPLICIT_YEAR_RE = re.compile(
    r"(?:^|[^0-9])(20(?:0[89]|1[0-9]|2[0-9]|30))(?=$|[^0-9]|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]|XX|xx)(?:$|[^0-9]))"
)
# Leading YYMM_ / YYMM- / YYMM<space> prefixes such as 2201_EB Coffee Table Book -> 2022, month 1
# Checked AFTER _EXPLICIT_YEAR_RE so 2012_Foo is parsed as year 2012, not 2020 month 12.
_LEADING_YYMM_RE = re.compile(
    r"^\s*[_\-\s]*(\d{2})(0[1-9]|1[0-2])(?=[_\-\s]|$)"
)
# Explicit YYYY_MM_DD / YYYY-MM-DD / YYYY.MM.DD / YYYY/MM/DD / YYYYMMDD for month extraction
_EXPLICIT_YMD_RE = re.compile(
    r"(?:^|[^0-9])(20(?:0[89]|1[0-9]|2[0-9]|30))[_\-./](0[1-9]|1[0-2])[_\-./](?:0[1-9]|[12]\d|3[01]|XX|xx)(?=$|[^0-9])"
)
_EXPLICIT_YYYYMMDD_RE = re.compile(
    r"(?:^|[^0-9])(20(?:0[89]|1[0-9]|2[0-9]|30))(0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]|XX|xx)(?=$|[^0-9])"
)
# Month names (full or 3-letter/4-letter abbreviations)
_MONTH_NAME_MAP: dict[str, int] = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}
_MONTH_NAME_RE = re.compile(
    r"(?<![A-Za-z])("
    + "|".join(sorted(_MONTH_NAME_MAP.keys(), key=len, reverse=True))
    + r")(?![A-Za-z])",
    re.IGNORECASE,
)

# Canonical city names paired with case-insensitive matching variants (ordered multi-word first)
_CITY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (
        canonical,
        re.compile(
            r"(?<![A-Za-z])(?:" + "|".join(re.escape(v) for v in variants) + r")(?![A-Za-z])",
            re.IGNORECASE,
        ),
    )
    for canonical, variants in (
        ("New Delhi", ("New Delhi", "New_Delhi", "New-Delhi")),
        ("Tamil Nadu", ("Tamil Nadu", "Tamil_Nadu", "Tamil-Nadu", "Tamilnadu")),
        ("Cape Town", ("Cape Town", "Cape_Town", "Cape-Town")),
        ("Hong Kong", ("Hong Kong", "Hong_Kong", "Hong-Kong", "HongKong")),
        ("New York", ("New York", "New_York", "New-York", "NYC")),
        ("Bengaluru", ("Bengaluru", "Bangalore", "BLR")),
        ("Jaipur", ("Jaipur",)),
        ("Mysore", ("Mysore", "Mysuru")),
        ("Kochi", ("Kochi", "Cochin")),
        ("Kathmandu", ("Kathmandu",)),
        ("Nepal", ("Nepal",)),
        ("Sikkim", ("Sikkim",)),
        ("Trivandrum", ("Trivandrum", "Thiruvananthapuram")),
        ("Delhi", ("Delhi",)),
        ("Mumbai", ("Mumbai", "Bombay")),
        ("Chennai", ("Chennai", "Madras")),
        ("Hyderabad", ("Hyderabad",)),
        ("Pune", ("Pune",)),
        ("Alleppey", ("Alleppey", "Alappuzha")),
        ("Gujarat", ("Gujarat",)),
        ("Odisha", ("Odisha", "Orissa")),
        ("Kerala", ("Kerala",)),
        ("Indore", ("Indore",)),
        ("Bhutan", ("Bhutan",)),
        ("Chikkaballapura", ("Chikkaballapura", "Chikkaballapur")),
        ("Kalburgi", ("Kalburgi", "Kalaburagi", "Gulbarga")),
        ("Kengeri", ("Kengeri",)),
        ("Amsterdam", ("Amsterdam",)),
        ("Bangkok", ("Bangkok",)),
        ("Beijing", ("Beijing",)),
        ("Berlin", ("Berlin",)),
        ("Brussels", ("Brussels",)),
        ("Copenhagen", ("Copenhagen",)),
        ("Durban", ("Durban",)),
        ("Hubli", ("Hubli", "Hubballi")),
        ("Istanbul", ("Istanbul",)),
        ("Jakarta", ("Jakarta",)),
        ("Johannesburg", ("Johannesburg",)),
        ("Kampala", ("Kampala",)),
        ("Lisbon", ("Lisbon",)),
        ("London", ("London",)),
        ("Lucknow", ("Lucknow",)),
        ("Nagpur", ("Nagpur",)),
        ("Nairobi", ("Nairobi",)),
        ("Paris", ("Paris",)),
        ("Perth", ("Perth",)),
        ("Shanghai", ("Shanghai",)),
        ("Shenzhen", ("Shenzhen",)),
        ("Shimla", ("Shimla",)),
        ("Singapore", ("Singapore",)),
        ("Srinagar", ("Srinagar",)),
        ("Xian", ("Xi'an", "Xian")),
        ("Yiwu", ("Yiwu",)),
        ("Bellagio", ("Bellagio",)),
        ("Incheon", ("Incheon",)),
        ("Miami", ("Miami",)),
    )
)

# Canonical IIHS project rules: (slug, display_name, regex)
_PROJECT_RULES: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    (
        "tesf",
        "TESF",
        re.compile(r"(?<![A-Za-z])(?:tesf|transforming[\s_\-]+education)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "urban-lens",
        "Urban Lens",
        re.compile(r"(?<![A-Za-z])(?:urban[\s_\-]*lens|ulff)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "ufp",
        "UFP",
        re.compile(r"(?<![A-Za-z])(?:ufp|urban[\s_\-]+fellow(?:s|ship)?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "claps-climigration",
        "CLAPs & Climigration",
        re.compile(r"(?<![A-Za-z])(?:claps?|climigration|climate[\s_\-]+adaptation)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "wellcome-trust",
        "Wellcome Trust",
        re.compile(r"(?<![A-Za-z])(?:wellcome(?:[\s_\-]+trust)?|welcome[\s_\-]+trust)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "campus-kengeri",
        "Campus & Kengeri",
        re.compile(r"(?<![A-Za-z])(?:kengeri|city[\s_\-]+campus|sadashivanagar|campus)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "upp-dopt-lbsnaa",
        "UPP / DoPT / LBSNAA",
        re.compile(r"(?<![A-Za-z])(?:upp|dopt|lbsnaa|urban[\s_\-]+practitioners?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "city-scripts",
        "City Scripts",
        re.compile(r"(?<![A-Za-z])city[\s_\-]*scripts(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "scmooc",
        "SCMOOC",
        re.compile(r"(?<![A-Za-z])(?:scmooc|sdg[\s_\-]+mooc|mooc)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "tnussp",
        "TNUSSP",
        re.compile(r"(?<![A-Za-z])(?:tnussp|tamil[\s_\-]+nadu[\s_\-]+urban[\s_\-]+sanitation|sanitation)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "peak",
        "PEAK",
        re.compile(r"(?<![A-Za-z])(?:peak(?:[\s_\-]+urban)?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "reset",
        "ReSET",
        re.compile(r"(?<![A-Za-z])reset(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "irula",
        "Irula",
        re.compile(r"(?<![A-Za-z])irula(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "who-public-health",
        "WHO & Public Health",
        re.compile(r"(?<![A-Za-z])(?:who|world[\s_\-]+health|public[\s_\-]+health|covid|pandemic)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "ericsson-sdgs",
        "Ericsson & SDGs",
        re.compile(r"(?<![A-Za-z])(?:ericsson|sdgs?|sustainable[\s_\-]+development)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "library-exhibitions",
        "Library & Exhibitions",
        re.compile(r"(?<![A-Za-z])(?:library|exhibitions?|curation)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "research-week-urban-arc",
        "Research Week & Urban ARC",
        re.compile(r"(?<![A-Za-z])(?:research[\s_\-]+week|urban[\s_\-]*arc)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "solar-decathlon-india",
        "Solar Decathlon India",
        re.compile(r"(?<![A-Za-z])(?:solar[\s_\-]+decathlon(?:[\s_\-]+india)?|sdi)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "assure",
        "ASSURE & Green Schools",
        re.compile(r"(?<![A-Za-z])(?:assure|green[\s_\-]+schools?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "know",
        "KNOW",
        re.compile(r"(?<![A-Za-z])(?:know|knowledge[\s_\-]+in[\s_\-]+action)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "cdri-glof",
        "CDRI & GLOF Sikkim",
        re.compile(r"(?<![A-Za-z])(?:cdri|glof|glacial[\s_\-]+lake)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "rwd-drla",
        "RwD & Disaster Recovery",
        re.compile(
            r"(?<![A-Za-z])(?:rwd|drla|recovering[\s_\-]+with[\s_\-]+dignity|disaster[\s_\-]+recovery)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "cariaa-crdp",
        "CARIAA & CRDP",
        re.compile(
            r"(?<![A-Za-z])(?:cariaa|crdp|climate[\s_\-]+resilient[\s_\-]+development)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "sup-ipcc",
        "SUP & IPCC Climate",
        re.compile(
            r"(?<![A-Za-z])(?:sup|ipcc|sustainable[\s_\-]+urban[\s_\-]+planning|ar6|climate[\s_\-]+change)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "publics-publictexts",
        "Publics & PublicTexts@IIHS",
        re.compile(r"(?<![A-Za-z])(?:publics|public[\s_\-]*texts?(?:@iihs)?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "iihs-screens-dwf",
        "IIHS Screens & Cinemascope",
        re.compile(
            r"(?<![A-Za-z])(?:iihs[\s_\-]+screens?|cinemascope|dwf|documentary[\s_\-]+with[\s_\-]+friends)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "ltueo-biodiversity",
        "LTUEO & Biodiversity",
        re.compile(
            r"(?<![A-Za-z])(?:ltueo|biodiversity|urban[\s_\-]+ecology|ecological[\s_\-]+observatory)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "clean-chikkaballapura",
        "Clean Chikkaballapura & SWM",
        re.compile(
            r"(?<![A-Za-z])(?:clean[\s_\-]+chikk?aball?apura?|chikk?aball?apura?|swm|solid[\s_\-]+waste)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "dravya",
        "Dravya",
        re.compile(r"(?<![A-Za-z])dravya(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "gcew-un",
        "GCEW & UN Agencies",
        re.compile(
            r"(?<![A-Za-z])(?:gcew|un[\s_\-]+habitat|undp|unicef|unesco|unep|un[\s_\-]+women|united[\s_\-]+nations)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "rmku-uphssp",
        "RMKU & UPHSSP",
        re.compile(
            r"(?<![A-Za-z])(?:rmku|uphssp|uttar[\s_\-]+pradesh[\s_\-]+health)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "jbf-childcare",
        "Julius Baer Foundation (JBF)",
        re.compile(
            r"(?<![A-Za-z])(?:jbf|julius[\s_\-]+baer|child[\s_\-]*care)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "ford-lakes",
        "Ford Foundation & Lakes",
        re.compile(
            r"(?<![A-Za-z])(?:ford(?:[\s_\-]+foundation)?|(?:bengaluru|bangalore|urban)[\s_\-]+lakes?|lakes?[\s_\-]+of[\s_\-]+(?:bengaluru|bangalore))(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "giz-swissnex",
        "GIZ, Swissnex & Partners",
        re.compile(
            r"(?<![A-Za-z])(?:giz|swissnex|rockefeller|gates[\s_\-]+foundation|bmz|dfid|fcdo|usaid|adb|world[\s_\-]+bank)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "irgs",
        "Internal Research Grants (IRGs)",
        re.compile(
            r"(?<![A-Za-z])(?:irgs?|internal[\s_\-]+research[\s_\-]+grants?)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "bup-mup-du",
        "BUP / MUP & Deemed University",
        re.compile(
            r"(?<![A-Za-z])(?:bup|mup|deemed[\s_\-]+university|iihs[\s_\-]+university|iihs[\s_\-]+du|bachelor[\s_\-]+of[\s_\-]+urban|master[\s_\-]+of[\s_\-]+urban)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "tasep-tod-gis",
        "TASEP, TOD & GIS",
        re.compile(
            r"(?<![A-Za-z])(?:tasep|tod|gis|transit[\s_\-]+oriented|geospatial|spatial[\s_\-]+lab)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "cdf-amrut",
        "CDF & AMRUT",
        re.compile(
            r"(?<![A-Za-z])(?:cdf|amrut|city[\s_\-]+development[\s_\-]+fund|smart[\s_\-]+cit(?:y|ies))(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "hixon-webinars",
        "Hixon Webinars",
        re.compile(r"(?<![A-Za-z])(?:hixon|webinars?)(?![A-Za-z])", re.IGNORECASE),
    ),
    (
        "board-institutional",
        "Board & Institutional",
        re.compile(
            r"(?<![A-Za-z])(?:board|governing|institutional|convocation|foundation[\s_\-]+day|annual[\s_\-]+report|agm|town[\s_\-]*hall)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
    (
        "media-lab-films",
        "Media Lab & Films",
        re.compile(
            r"(?<![A-Za-z])(?:media[\s_\-]*lab|documentary|films?|interviews?|b[\s_\-]*roll|podcast|showreel|trailer|promo)(?![A-Za-z])",
            re.IGNORECASE,
        ),
    ),
)

_CAMPUS_DRIVE_RE = re.compile(r"^\s*F?C\d+\b", re.IGNORECASE)


def extract_year(text: str) -> int | None:
    if not text:
        return None
    leading = _LEADING_YYMMDD_RE.search(text)
    if leading:
        yy = int(leading.group(1))
        if 8 <= yy <= 35:
            return 2000 + yy
    leading_yyxxxx = _LEADING_YYXXXX_RE.search(text)
    if leading_yyxxxx:
        yy = int(leading_yyxxxx.group(1))
        if 8 <= yy <= 35:
            return 2000 + yy
    explicit = _EXPLICIT_YEAR_RE.search(text)
    if explicit:
        return int(explicit.group(1))
    leading_yymm = _LEADING_YYMM_RE.search(text)
    if leading_yymm:
        yy = int(leading_yymm.group(1))
        if 8 <= yy <= 35:
            return 2000 + yy
    return None


def extract_month(text: str) -> int | None:
    if not text:
        return None
    leading = _LEADING_YYMMDD_RE.search(text)
    if leading:
        yy = int(leading.group(1))
        if 8 <= yy <= 35:
            return int(leading.group(2))
    ymd = _EXPLICIT_YMD_RE.search(text)
    if ymd:
        return int(ymd.group(2))
    yyyymmdd = _EXPLICIT_YYYYMMDD_RE.search(text)
    if yyyymmdd:
        return int(yyyymmdd.group(2))
    if not _EXPLICIT_YEAR_RE.search(text):
        leading_yymm = _LEADING_YYMM_RE.search(text)
        if leading_yymm:
            yy = int(leading_yymm.group(1))
            if 8 <= yy <= 35:
                return int(leading_yymm.group(2))
    month_name = _MONTH_NAME_RE.search(text)
    if month_name:
        return _MONTH_NAME_MAP[month_name.group(1).lower()]
    return None


def extract_city(text: str) -> str | None:
    if not text:
        return None
    for canonical, pattern in _CITY_PATTERNS:
        if pattern.search(text):
            return canonical
    return None


def match_project(text: str) -> tuple[str, str] | None:
    if not text:
        return None
    for slug, name, pattern in _PROJECT_RULES:
        if pattern.search(text):
            return slug, name
    return None


def classify_folder(
    folder_name: str,
    drive_name: str = "",
    drive_footage: str = "",
) -> dict[str, str | int | None]:
    """Classify an archive folder into canonical IIHS project, year, month, and city."""
    folder = (folder_name or "").strip()
    parsed_year = extract_year(folder)
    parsed_month = extract_month(folder)
    parsed_city = extract_city(folder)

    matched = match_project(folder)
    if matched is None:
        context = f"{drive_name} {drive_footage}".strip()
        matched = match_project(context)
    if matched is None and _CAMPUS_DRIVE_RE.match(drive_name or ""):
        matched = ("campus-kengeri", "Campus & Kengeri")

    project_slug, project_name = matched if matched is not None else ("other", "Other")
    return {
        "project_slug": project_slug,
        "project_name": project_name,
        "parsed_year": parsed_year,
        "parsed_month": parsed_month,
        "parsed_city": parsed_city,
    }
