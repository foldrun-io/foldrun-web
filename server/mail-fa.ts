// The mail CloudAgent sends in Persian (owner, 6 Dec 2026: nothing a CloudAgent
// person reads says foldrun, and CloudAgent's language is Persian). One
// function per mail the people at the door get: the sign-in and sign-up code,
// the reset, confirm and sign-up links, and the notices about a changed
// login. email.ts and the code routes call these when the brand is CloudAgent's;
// foldrun's mail is exactly what it was. The code is written in ASCII digits
// so it can be copied; every other number is Persian.

import { faWhen } from "@/lib/mail-layout";
import { RESET_TTL_MS, VERIFY_TTL_MS, SIGNUP_LINK_TTL_MS, lifetimeText } from "./lifetimes.ts";

export interface FaMail {
  subject: string;
  text: string;
}

const life = (ms: number) => lifetimeText(ms, "fa");
const via = (ip: string | null) => (ip ? ` (از ${ip})` : "");

export function resetMail(to: string, url: string, ip: string | null, name: string): FaMail {
  return {
    subject: `بازنشانی رمز عبور ${name}`,
    text:
      `کسی، احتمالاً خودتان، بازنشانی رمز عبور ${to} را خواسته است${via(ip)}.\n\n` +
      `گذاشتن رمز جدید:\n${url}\n\n` +
      `پیوند فقط یک بار و تا ${life(RESET_TTL_MS)} کار می‌کند.\n` +
      `اگر شما نخواسته‌اید، نادیده بگیرید: رمز شما تغییری نکرده و بدون این پیوند کسی نمی‌تواند آن را عوض کند.\n`,
  };
}

export function unverifiedCodeMail(to: string, url: string, ip: string | null, name: string): FaMail {
  return {
    subject: `برای ورود به ${name}، رمز عبور بگذارید`,
    text:
      `کسی، احتمالاً خودتان، برای ${to} کد ورود خواسته است${via(ip)}.\n\n` +
      `این نشانی هنوز تأیید نشده، پس کد نمی‌تواند شما را وارد کند. به‌جای آن رمز عبور بگذارید؛ نشانی شما هم تأیید می‌شود و بعد از آن با رمز عبور یا کد ایمیلی وارد می‌شوید.\n\n` +
      `گذاشتن رمز عبور:\n${url}\n\n` +
      `پیوند فقط یک بار و تا ${life(RESET_TTL_MS)} کار می‌کند.\n` +
      `اگر شما نخواسته‌اید، نادیده بگیرید: چیزی تغییر نکرده و بدون این ایمیل کسی نمی‌تواند از پیوند استفاده کند.\n`,
  };
}

const faDigits = (x: string | number) => String(x).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

export function welcomeAmount(usd: number, credits: number | null): string {
  return credits ? `${faDigits(credits)} اعتبار` : `${faDigits(usd.toFixed(2)).replace(".", "٫")} دلار`;
}

export function accountCreatedMail(name: string, tenant: string, to: string, url: string, amount: string | null): FaMail {
  const offer = amount ? `اگر برای اولین بار مالک سازمان می‌شوید، با تأیید ایمیل می‌توانید ${amount} هدیهٔ خوشامدگویی بگیرید. هر نشانی فقط یک بار این هدیه را می‌گیرد. هدیه پس از ۳۰ روز منقضی می‌شود.\n\n` : "";
  return {
    subject: `سازمان «${tenant}» شما در ${name} آماده است`,
    text: `سازمان «${tenant}» برای ${to} در ${name} ساخته شد.\n\nانتخاب رمز عبور:\n${url}\n\nپیوند یک‌بارمصرف است و ${life(RESET_TTL_MS)} اعتبار دارد.\n\n${offer}اگر منتظر این پیام نبودید، به همین ایمیل پاسخ دهید.\n`,
  };
}

export function verifyMail(to: string, url: string, name: string, trialCredits?: number): FaMail {
  const why = trialCredits
    ? `ایمیلتان را تأیید کنید تا نمایه‌تان فعال شود. ${faDigits(trialCredits)} اعتبار رایگان به سازمانتان اضافه می‌شود. نیازی به کارت نیست.`
    : `ایمیلتان را تأیید کنید تا نمایه‌تان فعال شود، اعلان اجراها را بگیرید و اگر لازم شد رمز عبورتان را بازنشانی کنید.`;
  const notYou = "اگر شما ثبت‌نام نکرده‌اید، تأیید نکنید: در صفحه ورود با همین نشانی «فراموشی رمز عبور» را بزنید تا ورود از دست آن شخص خارج شود و هر چه با آن ساخته شده پایان یابد.";
  const lifeText = `پیوند تا ${life(VERIFY_TTL_MS)} معتبر است.`;
  return {
    subject: `ایمیل خود را برای ${name} تأیید کنید`,
    text: `تأیید کنید که ${to} مال شماست.\n\nتأیید این نشانی:\n${url}\n\n${why} ${lifeText}\n\n${notYou}\n`,
  };
}

export function signupLinkMail(to: string, url: string, name: string): FaMail {
  return {
    subject: `ثبت‌نام در ${name} را کامل کنید`,
    text:
      `درخواست ثبت‌نام در ${name} با نشانی ${to} ثبت شده است. برای سازمانتان نام و برای نمایه‌تان رمز عبور انتخاب کنید.\n\n` +
      `تکمیل ثبت‌نام:\n${url}\n\n` +
      `پیوند تا ${life(SIGNUP_LINK_TTL_MS)} معتبر است.\n` +
      `اگر شما نبوده‌اید، این ایمیل را نادیده بگیرید: نمایه و سازمان با تکمیل ثبت‌نام ساخته می‌شوند.\n`,
  };
}

export function emailChangedMail(oldAddress: string, newAddress: string, name: string): FaMail {
  return {
    subject: `نشانی ورود نمایهٔ ${name} شما تغییر کرد`,
    text:
      `نشانی ورود نمایهٔ ${name} شما از ${oldAddress} به ${newAddress} تغییر کرد.\n\n` +
      `اگر خودتان بوده‌اید، کاری لازم نیست.\n\n` +
      `اگر شما نبوده‌اید، همین‌جا به این ایمیل پاسخ بدهید تا آن را برگردانیم.\n`,
  };
}

/** To the old address: support moved the login, at someone's request. */
export function loginMovedMail(name: string, tenant: string, from: string, to: string): FaMail {
  const at = faWhen(new Date());
  return {
    subject: `پشتیبانی ${name} نشانی ورود شما را تغییر داد`,
    text:
      `پشتیبانی ${name} در ${at} نشانی ورود شما به سازمان «${tenant}» را تغییر داد.\n\n` +
      `نشانی قبلی: ${from}\nنشانی جدید: ${to}\n\n` +
      `نشانی جدید باید تأیید شود. اگر خودتان این تغییر را خواسته‌اید، کاری لازم نیست.\n\n` +
      `اگر شما نخواسته‌اید، همین حالا به این ایمیل پاسخ بدهید تا آن را برگردانیم.\n`,
  };
}

export function emailChangeConfirmMail(to: string, from: string, url: string, name: string): FaMail {
  const lead = `کسی که با ${from} وارد شده می‌خواهد نشانی ورود ${name} خود را به ${to} ببرد.`;
  const after = `تا کلیک نکنید چیزی عوض نمی‌شود. پیوند فقط یک بار و تا ${life(VERIFY_TTL_MS)} کار می‌کند. اگر شما نخواسته‌اید، نادیده بگیرید.`;
  return {
    subject: `نشانی ورود جدید ${name} را تأیید کنید`,
    text: `${lead}\n\nنشانی ورود من را به اینجا ببر:\n${url}\n\n${after}\n`,
  };
}

export function emailTakenMail(to: string, from: string, name: string): FaMail {
  return {
    subject: `نشانی ورود ${name} شما تغییر نکرد`,
    text:
      `کسی که با ${from} وارد شده می‌خواست نشانی ورود ${name} خود را به ${to} ببرد، اما ${to} از قبل ورود ${name} دارد و چیزی تغییر نکرد.\n\n` +
      `اگر خودتان بوده‌اید، به‌جای آن با ${to} وارد شوید یا نشانی دیگری انتخاب کنید. اگر شما نبوده‌اید، نادیده بگیرید.\n`,
  };
}

/** "Your sign-in changed": `what` is the Persian phrase the caller gave ("رمز عبور شما تغییر کرد"). */
export function securityNoticeMail(what: string, to: string, ip: string | null, name: string): FaMail {
  const at = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }).format(new Date());
  return {
    subject: `${name}: ${what}`,
    text:
      `${what} در نمایهٔ ${name} با نشانی ${to}${via(ip)}، ${at} (UTC).\n\n` +
      `اگر خودتان بوده‌اید، کاری لازم نیست.\n` +
      `اگر شما نبوده‌اید، همین حالا از صفحه ورود «فراموشی رمز عبور» را بزنید و بعد در پروفایل، نشست‌ها و کلیدهای API را بررسی کنید.\n`,
  };
}

/** Support answered a case (support-cases.ts). */
export function caseAnsweredMail(number: number, subject: string, body: string, url: string, name: string, tenant: string): FaMail {
  return {
    subject: `پشتیبانی ${name} پاسخ داد: ${subject}`,
    text:
      `پشتیبانی ${name} به درخواست شمارهٔ ${faDigits(number)} سازمان «${tenant}» با موضوع «${subject}» پاسخ داد:\n\n` +
      `${body}\n\n` +
      `همهٔ گفتگو را در داشبورد ببینید و پاسخ دهید:\n${url}\n`,
  };
}
