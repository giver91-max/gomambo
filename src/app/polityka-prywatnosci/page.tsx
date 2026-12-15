import Link from "next/link";
import { OPERATOR_ADDRESS, OPERATOR_NAME } from "@/lib/site";
import type { Metadata } from "next";
import { SiteFooter } from "@/components/site-footer";
import { BackButton } from "@/components/back-button";
import { CookieSettingsLink } from "@/components/cookie-settings-link";

export const metadata: Metadata = {
  title: "Polityka prywatności",
  alternates: { canonical: "/polityka-prywatnosci" },
};

export default function PolitykaPrywatnosciPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b px-4 py-4 sm:px-6">
        <Link href="/" className="text-lg font-black tracking-tight">
          Go<span className="text-primary">Mambo</span>
        </Link>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-10">
        <BackButton />

        <div className="space-y-2">
          <h1 className="text-2xl font-bold">Polityka prywatności</h1>
          <p className="text-sm text-muted-foreground">Ostatnia aktualizacja: 15 grudnia 2026</p>
        </div>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">1. Administrator danych</h2>
          <p>
            Administratorem danych osobowych przetwarzanych w serwisie GoMambo (
            <a href="https://www.gomambo.pl" className="underline">
              www.gomambo.pl
            </a>
            ) jest {OPERATOR_NAME}, {OPERATOR_ADDRESS}, kontakt:{" "}
            <a href="mailto:kontakt@gomambo.pl" className="underline">
              kontakt@gomambo.pl
            </a>
            . Serwis jest obecnie prowadzony przed formalną rejestracją działalności
            gospodarczej — pełne dane rejestrowe zostaną uzupełnione po jej założeniu.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">2. Jakie dane przetwarzamy</h2>
          <ul className="list-disc space-y-1 pl-6">
            {/* The phone is not optional: middleware sends every account
                without one to /uzupelnij-dane before the dashboard opens. */}
            <li>
              dane konta: imię i nazwisko, adres e-mail, hasło (przechowywane wyłącznie w postaci
              skrótu kryptograficznego), numer telefonu (wymagany do korzystania z konta),
              opcjonalnie zdjęcie profilowe, ustawienia powiadomień oraz data i wersja
              zaakceptowanego Regulaminu,
            </li>
            <li>
              dane ogłoszeń dodawanych przez właścicieli pojazdów: marka, model, rok, cena, miasto,
              opis, zdjęcia auta, dostępność, a także dane wymagane do dopuszczenia auta: numer
              rejestracyjny, plik polisy OC, daty ważności OC i badania technicznego oraz
              oświadczenie o prawie do wynajmu auta,
            </li>
            {/* What /dashboard/firma collects. For a sole trader (JDG) these
                identify a person, so they are personal data too. */}
            <li>dane firmy podawane przez wypożyczalnie przy zakładaniu konta firmy: nazwa firmy, NIP, REGON, numer KRS, adres, e-mail i telefon kontaktowy, miasto działalności i opis firmy, a także przesłane dokumenty firmy (np. odpis z KRS, wydruk z CEIDG, potwierdzenie NIP, polisa floty) — w przypadku jednoosobowej działalności gospodarczej są to również dane osobowe,</li>
            <li>
              weryfikacja tożsamości: zdjęcia obu stron prawa jazdy (wraz z danymi widocznymi na
              dokumencie) i selfie zrobione na żywo; za Twoją zgodą także wyniki automatycznej
              oceny tych zdjęć — wynik porównania twarzy z selfie i z dokumentu (procent
              zgodności, czyli <strong>dane biometryczne</strong>), odczytana data ważności prawa
              jazdy i ocena ostrości selfie — oraz historia udzielenia i wycofania tej zgody,
            </li>
            <li>
              potwierdzenie tożsamości przed odbiorem auta: nowe selfie, za Twoją zgodą wynik jego
              automatycznego porównania ze zdjęciem w prawie jazdy, oraz decyzja osoby wydającej
              auto,
            </li>
            <li>
              rezerwacje i płatności: auto, terminy, kwoty, status płatności, kaucji, zwrotów i
              dopłat, identyfikatory płatności w Stripe (danych karty nie widzimy i nie
              przechowujemy), przy płatności przelewem — dane z potwierdzenia przelewu; u
              właścicieli — identyfikator konta wypłat Stripe,
            </li>
            <li>
              zdjęcia wykonywane przy odbiorze i zwrocie pojazdu, zgłoszenia szkód, treść
              wiadomości w czacie (między użytkownikami oraz z zespołem GoMambo), oceny i opinie,
            </li>
            <li>
              adres IP oraz dane techniczne przeglądarki — w zakresie niezbędnym do zapewnienia
              bezpieczeństwa i poprawnego działania Serwisu.
            </li>
          </ul>
          <p>
            Podanie danych jest dobrowolne, ale bez danych konta, numeru telefonu i zatwierdzonej
            weryfikacji tożsamości nie można dodawać aut ani ich wynajmować. Zgoda na
            automatyczne porównanie twarzy jest w pełni dobrowolna — bez niej zdjęcia sprawdza
            człowiek (sekcja 4).
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">3. Cele i podstawy prawne przetwarzania</h2>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              założenie i prowadzenie konta, publikacja ogłoszeń, rezerwacje, płatności, kaucje i
              wypłaty, komunikacja w sprawie wynajmu oraz przekazanie danych potrzebnych do
              odbioru auta — art. 6 ust. 1 lit. b RODO (wykonanie umowy),
            </li>
            <li>
              weryfikacja tożsamości i prawa jazdy przez człowieka (zdjęcia dokumentu i selfie)
              oraz potwierdzenie tożsamości przed odbiorem auta przez osobę wydającą auto — art. 6
              ust. 1 lit. b i f RODO (wykonanie umowy oraz prawnie uzasadniony interes w
              bezpieczeństwie wynajmu i przeciwdziałaniu oszustwom),
            </li>
            <li>
              automatyczne porównanie twarzy (dane biometryczne) i automatyczne zatwierdzenie
              weryfikacji — art. 9 ust. 2 lit. a oraz art. 22 ust. 2 lit. c RODO (Twoja wyraźna
              zgoda); szczegóły w sekcji 4,
            </li>
            <li>
              wypełnianie obowiązków prawnych, np. podatkowych i rachunkowych, rozpatrywanie
              reklamacji oraz odpowiadanie na żądania uprawnionych organów — art. 6 ust. 1 lit. c
              RODO,
            </li>
            <li>
              bezpieczeństwo Serwisu (ochrona formularzy przed botami, logi techniczne, wykrywanie
              nadużyć), powiadomienia e-mail i SMS o koncie, rezerwacjach i ogłoszeniach, obsługa
              zapytań w czacie, rozstrzyganie sporów oraz ustalanie, dochodzenie i obrona roszczeń
              — art. 6 ust. 1 lit. f RODO (prawnie uzasadniony interes administratora),
            </li>
            <li>
              statystyki odwiedzin (Google Analytics) — art. 6 ust. 1 lit. a RODO (Twoja zgoda na
              cookies analityczne).
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">
            4. Automatyczne porównanie twarzy i decyzje automatyczne
          </h2>
          <p>
            Za Twoją wyraźną zgodą porównujemy selfie ze zdjęciem w prawie jazdy w usłudze Amazon
            Rekognition (Amazon Web Services, region w Unii Europejskiej). Automat sprawdza też,
            czy na selfie jest jedna osoba i czy zdjęcie jest ostre, czy dokument jest prawem
            jazdy i czy jego data ważności (pole 4b) nie minęła.
          </p>
          <p>
            Gdy wszystkie warunki są spełnione — zgodność twarzy co najmniej 99%, jedna osoba w
            kadrze, dokument jest prawem jazdy, data ważności nie minęła, selfie jest ostre, a
            wcześniej nie odrzuciliśmy Twojej weryfikacji — konto zostaje zatwierdzone
            automatycznie, bez udziału człowieka. To decyzja oparta wyłącznie na zautomatyzowanym
            przetwarzaniu (art. 22 RODO), podejmowana na podstawie Twojej wyraźnej zgody. Automat
            nigdy nie odrzuca weryfikacji — każdy inny przypadek rozstrzyga człowiek z zespołu
            GoMambo, który może też w każdej chwili sprawdzić weryfikację zatwierdzoną
            automatycznie. Masz prawo do interwencji człowieka, do przedstawienia własnego
            stanowiska i do zakwestionowania decyzji — napisz na{" "}
            <a href="mailto:kontakt@gomambo.pl" className="underline">
              kontakt@gomambo.pl
            </a>
            .
          </p>
          <p>
            Zgoda jest dobrowolna. Bez niej zdjęcia sprawdza człowiek z zespołu GoMambo (zwykle w
            ciągu 24 godzin), a zdjęć nie przesyłamy do Amazon Web Services.
          </p>
          <p>
            Zgodę możesz wycofać w każdej chwili przyciskiem „Wycofaj zgodę biometryczną” w
            profilu (sekcja „Weryfikacja tożsamości”) albo pisząc na{" "}
            <a href="mailto:kontakt@gomambo.pl" className="underline">
              kontakt@gomambo.pl
            </a>
            . Od razu usuwamy wtedy selfie z weryfikacji tożsamości i wszystkie wyniki porównań
            twarzy. Weryfikację zatwierdzoną albo czekającą na sprawdzenie trzeba wtedy powtórzyć —
            można to zrobić bez porównania twarzy. W takim przypadku do czasu zatwierdzenia nowej
            weryfikacji nie można dodawać aut ani rezerwować, a opublikowane prywatne auta
            wstrzymujemy. Po jej zatwierdzeniu wracają do katalogu te, które mają oświadczenie o
            prawie do wynajmu i nie mają wygasłego OC ani badania technicznego; auta wstrzymane
            wcześniej przez Ciebie pozostają wstrzymane (możesz je wtedy wznowić). Odrzucona
            weryfikacja pozostaje odrzucona. Selfie sprzed odbioru auta, które
            czeka jeszcze na potwierdzenie osoby wydającej auto, zostaje do tego potwierdzenia
            (już bez wyniku porównania) i usuwamy je zaraz po nim. Wycofanie zgody nie wpływa na
            zgodność z prawem przetwarzania przed jej wycofaniem.
          </p>
          <p>
            Przed odbiorem auta prosimy o nowe selfie. Osoba wydająca auto widzi je razem ze
            zdjęciami Twojego prawa jazdy do chwili potwierdzenia. Za Twoją odrębną zgodą selfie
            jest dodatkowo porównywane automatycznie, a wynik jest dla osoby wydającej auto tylko
            podpowiedzią — decyzję zawsze podejmuje człowiek.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">5. Odbiorcy danych</h2>
          <p>Twoje dane otrzymują:</p>
          <ul className="list-disc space-y-1 pl-6">
            {/* Matches what the database exposes (profile_cards, 0054): the
                other side gets no phone number. The renter receives the
                owner's phone only in the pickup details, after confirmation. */}
            <li>
              druga strona wynajmu albo rozmowy — osoba, z którą masz rezerwację lub rozmowę w
              czacie, widzi imię i nazwisko, zdjęcie profilowe i wiadomości. Przed odbiorem auta
              osoba wydająca auto widzi Twoje selfie i zdjęcia prawa jazdy do chwili
              potwierdzenia, a najemca po potwierdzeniu otrzymuje w danych do odbioru numer
              rejestracyjny auta oraz imię, nazwisko i telefon właściciela,
            </li>
            <li>
              zespół GoMambo (administratorzy Serwisu) — w zakresie potrzebnym do weryfikacji,
              obsługi rezerwacji, płatności, kaucji i zgłoszeń; ma też wgląd w treść rozmów w
              czacie, np. przy wyjaśnianiu zgłoszeń, sporów i podejrzeń nadużyć.
            </li>
          </ul>
          <p>Podmioty przetwarzające dane na nasze zlecenie:</p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              Supabase Inc. — baza danych, logowanie i przechowywanie plików (serwery w UE,
              Frankfurt),
            </li>
            <li>Vercel Inc. — hosting Serwisu (funkcje serwera w UE, Frankfurt),</li>
            <li>Resend Inc. — wysyłka wiadomości e-mail,</li>
            <li>
              Amazon Web Services — usługa Amazon Rekognition, wyłącznie za Twoją zgodą: porównanie
              twarzy, wykrycie twarzy na zdjęciach, odczyt daty ważności i ocena czytelności prawa
              jazdy; przetwarzanie odbywa się w regionie AWS w Unii Europejskiej,
            </li>
            <li>SMSAPI — wysyłka SMS, jeśli włączysz powiadomienia SMS,</li>
            <li>
              Google Ireland Ltd. — Google reCAPTCHA (ochrona formularzy przed botami) oraz,
              wyłącznie po wyrażeniu zgody na cookies analityczne, Google Analytics.
            </li>
          </ul>
          <p>
            Samodzielni administratorzy (przetwarzają dane na własny rachunek, według własnych
            polityk prywatności):
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              Stripe Payments Europe, Ltd. (Irlandia) — płatności kartą, kaucje i wypłaty dla
              właścicieli. Dane karty podajesz bezpośrednio Stripe. Właściciele zakładający konto
              wypłat przechodzą weryfikację tożsamości (KYC) prowadzoną przez Stripe.{" "}
              <a
                href="https://stripe.com/pl/privacy"
                className="underline"
                target="_blank"
                rel="noreferrer"
              >
                Polityka prywatności Stripe
              </a>
              ,
            </li>
            <li>
              OpenStreetMap Foundation oraz unpkg.com — przy wyświetlaniu mapy Twoja przeglądarka
              pobiera z ich serwerów fragmenty mapy i ikony, przekazując im swój adres IP,
            </li>
            <li>
              organy publiczne i sądy — gdy obowiązek przekazania danych wynika z przepisów prawa.
            </li>
          </ul>
          <p>
            Niektórzy z tych dostawców to firmy z USA albo należące do grup z USA, więc dane mogą
            być przekazywane poza Europejski Obszar Gospodarczy. Odbywa się to na podstawie
            decyzji Komisji Europejskiej stwierdzającej odpowiedni stopień ochrony (EU-US Data
            Privacy Framework) — wobec dostawców nią objętych — albo standardowych klauzul
            umownych zatwierdzonych przez Komisję Europejską.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">6. Okres przechowywania danych</h2>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              Konto i dane z nim związane (ogłoszenia, rezerwacje, wiadomości, opinie, zdjęcia z
              odbioru i zwrotu, zgłoszenia) — do usunięcia konta. Konto usuniesz w profilu („Usuń
              konto”) albo na prośbę wysłaną na kontakt@gomambo.pl. Usunięcie konta trwale usuwa
              te dane z naszej bazy i plików — także rezerwacje i rozmowy widoczne dla drugiej
              strony. Konta nie można usunąć, dopóki trwa rozliczenie kaucji.
            </li>
            <li>
              Dane płatności przechowywane przez Stripe — przez okres wymagany od Stripe
              przepisami (m.in. o przeciwdziałaniu praniu pieniędzy), także po usunięciu konta w
              GoMambo.
            </li>
            <li>
              Zdjęcia prawa jazdy — do usunięcia konta albo do kolejnej weryfikacji (poprzednie
              zdjęcia usuwamy w chwili zapisania nowych).
            </li>
            <li>
              Selfie z weryfikacji tożsamości — do kolejnej weryfikacji (poprzednie selfie usuwamy
              w chwili zapisania nowego) albo do usunięcia konta, na wypadek reklamacji lub
              wyjaśniania nadużyć; po wycofaniu zgody na porównanie twarzy — od razu.
            </li>
            <li>
              Selfie zrobione przed odbiorem auta — do usunięcia konta; po wycofaniu zgody na
              automatyczne porównanie usuwamy je zaraz po potwierdzeniu tożsamości przez osobę
              wydającą auto (albo przez GoMambo), a jeśli potwierdzenie już nastąpiło — od razu.
            </li>
            <li>
              Zdjęcia z niedokończonej weryfikacji (np. przerwanej sesji na telefonie albo
              wysyłki, która nie doszła do skutku) — usuwamy, gdy zaczniesz nową weryfikację, a
              najpóźniej razem z kontem.
            </li>
            <li>
              Wynik automatycznego porównania twarzy i szczegóły automatycznej oceny — do
              kolejnej weryfikacji, wycofania zgody albo usunięcia konta.
            </li>
            <li>
              Historia udzielenia i wycofania zgody na porównanie twarzy — do usunięcia konta,
              jako dowód zgody.
            </li>
            <li>Decyzja w sprawie cookies — 12 miesięcy, w Twojej przeglądarce.</li>
            <li>
              Logi techniczne u dostawców hostingu — krótko, zwykle nie dłużej niż 7 dni.
            </li>
          </ul>
          <p>
            Jeżeli przepisy (np. podatkowe) wymagają dłuższego przechowywania określonych danych,
            przechowujemy je przez okres wymagany prawem.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">7. Twoje prawa</h2>
          <p>W związku z przetwarzaniem danych osobowych przysługuje Ci prawo do:</p>
          <ul className="list-disc space-y-1 pl-6">
            <li>dostępu do danych i otrzymania ich kopii,</li>
            <li>sprostowania danych,</li>
            <li>usunięcia danych — konto możesz usunąć w profilu („Usuń konto”),</li>
            <li>ograniczenia przetwarzania,</li>
            <li>przenoszenia danych przetwarzanych na podstawie umowy lub zgody,</li>
            <li>sprzeciwu wobec przetwarzania opartego na prawnie uzasadnionym interesie,</li>
            <li>
              wycofania zgody w dowolnym momencie — zgodę na porównanie twarzy wycofasz
              przyciskiem „Wycofaj zgodę biometryczną” w profilu, a zgodę na cookies analityczne
              linkiem „Ustawienia cookies” w stopce strony; wycofanie zgody nie wpływa na
              zgodność z prawem przetwarzania przed jej wycofaniem,
            </li>
            <li>
              przy automatycznym zatwierdzeniu weryfikacji — interwencji człowieka, przedstawienia
              własnego stanowiska i zakwestionowania decyzji (art. 22 ust. 3 RODO),
            </li>
            <li>
              wniesienia skargi do Prezesa Urzędu Ochrony Danych Osobowych (ul. Stawki 2, 00-193
              Warszawa), jeśli uznasz, że przetwarzanie narusza RODO.
            </li>
          </ul>
          <p>
            Aby skorzystać z tych praw, napisz na{" "}
            <a href="mailto:kontakt@gomambo.pl" className="underline">
              kontakt@gomambo.pl
            </a>
            . Odpowiemy bez zbędnej zwłoki, najpóźniej w ciągu miesiąca.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">8. Pliki cookies</h2>
          <p>
            Serwis używa niezbędnych plików cookies: utrzymujących sesję zalogowanego
            użytkownika, zapamiętujących Twoją decyzję w sprawie cookies (plik
            gomambo-cookie-consent, 12 miesięcy) oraz cookies Google reCAPTCHA, chroniących
            formularze przed botami i spamem. Te pliki są potrzebne do bezpiecznego działania
            Serwisu i nie wymagają zgody.
          </p>
          <p>
            Za Twoją zgodą Serwis korzysta z plików cookies Google Analytics (statystyki
            odwiedzin: liczba wizyt, odwiedzane podstrony, źródła wizyt). Na stronach z poufnym
            adresem (linki logowania z e-maila, sesja weryfikacji na telefonie) Google Analytics
            nie działa. Zgodę możesz w każdej chwili zmienić lub wycofać przyciskiem{" "}
            <CookieSettingsLink className="underline" /> (także w stopce strony); po wycofaniu
            wyłączamy Google Analytics i usuwamy jego pliki cookies z Twojej przeglądarki. Brak
            zgody nie ogranicza żadnych funkcji Serwisu. Więcej o przetwarzaniu danych przez
            Google:{" "}
            <a
              href="https://policies.google.com/privacy"
              className="underline"
              target="_blank"
              rel="noreferrer"
            >
              polityka prywatności Google
            </a>
            .
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">9. Bezpieczeństwo danych</h2>
          <p>
            Hasła przechowujemy wyłącznie w postaci skrótu kryptograficznego. Dostęp do danych w
            bazie ograniczają reguły bezpieczeństwa (Row Level Security): każdy użytkownik ma
            dostęp do własnych danych oraz do danych drugiej strony w zakresie opisanym w sekcji
            5. Zdjęcia dokumentów i selfie przechowujemy w prywatnym magazynie plików, a podgląd
            jest możliwy tylko przez krótko ważne linki.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">10. Kontakt</h2>
          <p>
            W sprawach dotyczących ochrony danych osobowych napisz na adres{" "}
            <a href="mailto:kontakt@gomambo.pl" className="underline">
              kontakt@gomambo.pl
            </a>
            .
          </p>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
