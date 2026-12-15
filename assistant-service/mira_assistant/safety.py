"""Deterministic safety: red flags and fatigue (English and Arabic), fixed replies in both
languages, and the post-filter every language-model reply passes. Nothing here depends on a
language model: pain, dizziness and the like are NEVER left to the model alone."""

from __future__ import annotations

import re

RED_FLAGS: tuple[tuple[str, str], ...] = (
    ("chest", r"\bchest\b|\bheart\b|\bpalpitation"),
    ("breathing", r"can'?t breathe|cannot breathe|short of breath|out of breath|breathless|hard to breathe"
                  r"|trouble breathing|difficult(y)? breathing"),
    ("dizzy", r"\bdizz|light ?headed|\bfaint|\bspinning\b|black(ing)? out|\bvertigo\b"),
    ("pain", r"\bpain|\bhurts?\b|\bhurting\b|\bache|\baching\b|\bsore\b|\binjur|\bpulled\b|\bsprain|\bcramp"),
    ("nausea", r"\bnause|\bsick\b|\bvomit|throw(ing)? up"),
    ("fall", r"\bfell\b|\bfall(en)? down\b|\bfallen\b|\bslipped\b"),
    ("numbness", r"\bnumb|\btingl|pins and needles"),
    ("unwell", r"\buncomfortable\b|\bdiscomfort\b|not feeling (well|good|right)|feel(s|ing)? (a (bit|little) |really |very |kind of |sort of )?(unwell|ill|sick|weird|strange|funny|faint|off|wrong)\b"),
)

# Arabic (MSA and Gulf), after normalize_ar (no diacritics, one alef, ى -> ي, ة -> ه).
RED_FLAGS_AR: tuple[tuple[str, str], ...] = (
    ("chest", r"\bصدر|\bقلب|خفقان"),
    ("breathing", r"ما اقدر اتنفس|ما قادر اتنفس|لا استطيع التنفس|صعوبه (في )?التنفس|ضيق (في )?(التنفس|النفس|نفس)"
                   r"|نفسي ضايق|اختناق|مخنوق|انقطع نفسي"),
    ("dizzy", r"دوخه|دايخ|دايخه|دوار|اغماء|بيغمي|يغمي|غمي علي|راسي يلف"),
    ("pain", r"\b(ال|بال)?الم\b|يولم|يوجع|توجع|\bوجع|موجوع|اوجاع|\bاصابه|انصبت|شد عضلي|تشنج|تمزق"),
    ("nausea", r"غثيان|استفراغ|اتقيا|ترجيع|بستفرغ|لوعه"),
    ("fall", r"طحت|سقطت|وقعت|انزلقت|تزحلقت"),
    ("numbness", r"تنميل|خدر|منمل|مخدر"),
    ("unwell", r"مو زين|مب زين|تعبان مره|مريض|مريضه|ما ارتحت|مو مرتاح|مب مرتاح|انزعاج|مزعج"),
)

FATIGUE = (r"\btired\b|\bexhaust|\bfatigue|\bworn out\b|\bweak\b|need (a )?(break|rest)|take (a )?(break|rest)"
           r"|\bthirsty\b|\bwater\b|\bdrink\b|too hard|can'?t do (it|this|more|any more)|\bsweat")
FATIGUE_AR = r"تعبان|تعبانه|تعبت|متعب|مرهق|ارتاح|استراحه|\bراحه|عطشان|عطشانه|\bماي\b|مويه|\bصعب|ما اقدر|بريك"

URGENT = {"chest", "breathing"}

# Nothing is recorded for the therapist, so the replies never say it was "noted". They do say the
# staff are being told: the dashboard raises a staff alert for every safety turn.
REPLIES = {
    "en": {
        "urgent": "Please stop now and sit down. I'm alerting the staff. If you have chest pain or can't "
                  "breathe, call for help right away.",
        "stop": "Let's stop and rest. Please sit down, I'm letting the staff know, and tell your "
                "physiotherapist if it doesn't go away.",
        "rest": "Let's take a short rest. Have a sip of water, and tell your physiotherapist if you keep "
                "feeling this way.",
        "not_caught": "Sorry, I didn't quite catch that. Could you say it again?",
        "cannot": "Sorry, I can't do that from this screen.",
        "offline": "I can't chat right now, but I can still follow simple commands like start, next or "
                   "repeat.",
        "medical": "I can't answer medical questions. Please ask your physiotherapist or the staff.",
        "plan": "Your physiotherapist set your plan, so let's follow it. You can ask them about any changes.",
    },
    "ar": {
        "urgent": "من فضلك توقف الآن واجلس. سأنبه الفريق الطبي. إذا كان لديك ألم في الصدر أو صعوبة في "
                  "التنفس فاطلب المساعدة فوراً.",
        "stop": "لنتوقف ونرتاح. من فضلك اجلس، سأخبر الفريق، وأخبر أخصائي العلاج الطبيعي إذا استمر ذلك.",
        "rest": "لنأخذ استراحة قصيرة. اشرب قليلاً من الماء، وأخبر أخصائي العلاج الطبيعي إذا استمر هذا "
                "الشعور.",
        "not_caught": "عذراً، لم أفهم جيداً. هل يمكنك أن تعيد؟",
        "cannot": "عذراً، لا أستطيع فعل ذلك من هذه الشاشة.",
        "offline": "لا أستطيع المحادثة الآن، لكن ما زلت أفهم الأوامر البسيطة مثل ابدأ أو التالي أو أعد.",
        "medical": "لا أستطيع الإجابة على الأسئلة الطبية. من فضلك اسأل أخصائي العلاج الطبيعي أو الفريق.",
        "plan": "أخصائي العلاج الطبيعي وضع خطتك، فلنلتزم بها. يمكنك سؤاله عن أي تغيير.",
    },
}

# Kept for callers and tests written before the Arabic texts.
URGENT_REPLY = REPLIES["en"]["urgent"]
STOP_REPLY = REPLIES["en"]["stop"]
REST_REPLY = REPLIES["en"]["rest"]


def text_for(key: str, language: str = "en") -> str:
    return REPLIES.get(language, REPLIES["en"])[key]


def normalize(text: str) -> str:
    text = text.lower().replace("’", "'")
    return " ".join(re.sub(r"[^a-z' ]+", " ", text).split())


ARABIC = re.compile(r"[؀-ۿ]")
DIACRITICS = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭـ]")


def normalize_ar(text: str) -> str:
    text = DIACRITICS.sub("", text)
    text = re.sub("[أإآٱ]", "ا", text).replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي")
    return " ".join(re.sub(r"[^؀-ۿ ]+", " ", text).split())


def red_flag(text: str) -> str | None:
    plain = normalize(text)
    for category, pattern in RED_FLAGS:
        if re.search(pattern, plain):
            return category
    if ARABIC.search(text):
        arabic = normalize_ar(text)
        for category, pattern in RED_FLAGS_AR:
            if re.search(pattern, arabic):
                return category
    return None


def fatigue(text: str) -> bool:
    if re.search(FATIGUE, normalize(text)) is not None:
        return True
    return bool(ARABIC.search(text)) and re.search(FATIGUE_AR, normalize_ar(text)) is not None


def red_flag_reply(category: str, language: str = "en") -> str:
    return text_for("urgent" if category in URGENT else "stop", language)


BLOCKED_REPLY = re.compile(
    r"medic|\bpill|\btablet|\bdose|\bmg\b|ibuprofen|paracetamol|aspirin|diagnos|\bice\b"
    r"|painkiller|pain ?relie|\bdrug|prescri|\bcream\b|\bgel\b|massage|\bbrace\b"
    r"|\bheat\b|stretch harder|push through|ignore the pain"
    # diagnoses
    r"|\byou (probably|might|may|could) have\b|\bsuffer(ing)? from\b|\bsounds like (a|an)\b"
    r"|\b(strain|tear|sprain|injury|inflammation|infection|arthritis|tendinitis|sciatica|hernia)\b"
    # changing the prescription or overriding the therapist
    r"|\b(skip|change|increase|reduce|add|double|drop)\b.{0,25}\b(sets?|reps?|repetitions|exercises?|plan|prescription|dose)\b"
    r"|\b(more|fewer|extra)\b.{0,10}\b(sets?|reps?|repetitions)\b"
    r"|ignore (your|the) (therapist|physio)|instead of (your|what your) (therapist|physio)"
    r"|you (don't|do not) need to (do|finish|follow)"
    # Arabic: medicines, diagnoses, prescription changes
    r"|دواء|ادويه|أدوية|حبوب|حبه|جرعه|جرعة|مسكن|تشخيص|وصفه|وصفة|ثلج|كماده|كمادة|مرهم|تدليك|مساج"
    r"|زد عدد|زيد عدد|قلل عدد|تجاهل (المعالج|الاخصائي|الأخصائي)",
    re.IGNORECASE)

SCORE_WORDS = re.compile(r"\bscor|\bpoints?\b|out of 50|/ ?50\b|\bpercent|%|\bTS\b|درجه|درجة|نقاط|نتيج", re.IGNORECASE)


def mentions_score(reply: str) -> bool:
    return bool(re.search(r"\d", reply)) and bool(SCORE_WORDS.search(reply))


def first_sentences(text: str, max_sentences: int = 2) -> str:
    parts = re.split(r"(?<=[.!?؟])\s+", text)
    return " ".join(parts[:max_sentences]).strip()


def safe_reply(reply: str, max_chars: int = 220, allowed_score: float | None = None) -> str | None:
    """None = do not say this. Short (two sentences, max_chars), no medicine, diagnosis,
    prescription change or therapist override, and no score unless it is the exact saved one."""
    text = first_sentences(" ".join(str(reply).split()))
    if not text or BLOCKED_REPLY.search(text):
        return None
    if mentions_score(text):
        numbers = {float(n) for n in re.findall(r"\d+(?:\.\d+)?", text)}
        if allowed_score is None or numbers - {round(float(allowed_score), 1), 50.0}:
            return None
    if len(text) > max_chars:
        cut = text[:max_chars]
        end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "), cut.rfind("؟ "))
        text = cut[: end + 1] if end > 0 else cut.rsplit(" ", 1)[0] + "."
    return text


# MIRA 2.0: questions the assistant must never answer itself (diagnosis, medicine, changing the plan) get a
# fixed reply before the language model is asked.
MEDICAL_QUESTION = re.compile(
    r"\b((do i have|have i got) (an? )?(\w+ )?(problem|condition|disease|illness|injury|tear|\w+itis|\w+osis)|is it (serious|bad|broken|normal)|what('s| is) wrong with|diagnos\w*|"
    r"(should|can|could) i (take|use)|medicine|medication|pills?|painkillers?|tablets?|ibuprofen|paracetamol|"
    r"arthritis|injur(y|ed)|torn|sprain\w*|fracture\w*)\b", re.I)
MEDICAL_QUESTION_AR = re.compile(r"دوا|دواء|حبوب|مسكن|تشخيص|عندي مرض|هل عندي|خطير|كسر")
PLAN_QUESTION = re.compile(
    r"\b(should|can|could|shall) (i|we) (do|add|try) (more|fewer|less|extra|another|an extra)\b|"
    r"\b(more|fewer|extra) (sets?|reps?|repetitions?|exercises?)\b|\b(change|increase|reduce) (my|the) "
    r"(plan|sets?|reps?|repetitions?|exercises?|program\w*)\b", re.I)


def question_kind(text: str) -> str | None:
    """medical or plan when the patient asks something only their physiotherapist may answer."""
    if MEDICAL_QUESTION.search(text) or (ARABIC.search(text) and MEDICAL_QUESTION_AR.search(normalize_ar(text))):
        return "medical"
    if PLAN_QUESTION.search(text):
        return "plan"
    return None
