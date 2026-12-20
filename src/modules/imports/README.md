# Importy

Moduł `imports` koordynuje import produktów i pojazdów z Bolmy oraz aktualizację danych z Optimy. Zastępuje także skrypt CLI `seedVehicles.ts` i polecenie `db-seed:vehicles`. Importer BaseLinkera i wspólny seeder produktów zostały usunięte.

`imports.routes.ts` → `imports.controller.ts` → `imports.service.ts` → `repositories/bolmaImportRepository.ts`.
Walidacja i mapowanie danych do importu są w `mapper/bolmaProduct.mapper.ts`, a trwały dziennik i raport XLSX w `report/imports.report.ts`. Katalog raportów, nazewnictwo i wyszukiwanie najnowszego pliku są w `uploads/imports.upload.ts`, z użyciem wspólnego `getUploadDirectory`. Kontroler odpowiada za wysłanie pliku przez `res.download`. Synchronizacja pojazdów jest w `repositories/bolmaVehicleRepository.ts`, a jej arkusze w `report/bolmaVehicle.report.ts`. Adapter i konfiguracja MySQL są w module `../bolma`, z którego korzysta również moduł `product`.

## Konfiguracja integracji

`config/imports.config.ts` zawiera parametry integracji: identyfikator, nazwę i silnik bazy oraz cennik, rodzaj ceny i walutę Optimy. Endpointy konfiguracji zwracają wspólne pola `ImportConfiguration`, uzupełnione o dane właściwe dla źródła: `sslEnabled` dla Bolmy oraz `priceList`, `priceType` i `currency` dla Optimy. Serwis dodaje bieżący stan `isConfigured` i ustawienie SSL z konfiguracji środowiska. Sekrety połączenia pozostają wyłącznie na backendzie.

Opisy kafelków i modalów, kroki synchronizacji, uwagi i opisy raportów są częścią komponentów frontendu. Parametry techniczne są wyświetlane z odpowiedzi API; teksty dotyczące cennika interpolują jego numer, rodzaj ceny i walutę. Stała `OPTIMA_PRICE` na backendzie jest używana przez odpowiedź API, zapytanie SQL, mapper, audyt i raport.

## API i uprawnienia

- `GET /imports/bolma/configuration` — bezpieczny odczyt konfiguracji, `INTEGRATION:READ`.
- `GET /imports/bolma/status` — sprawdzenie połączenia MySQL dla zalogowanego użytkownika; korzysta z niego także kafelek pulpitu.
- `POST /imports/bolma/products` — `{ confirmed: true }`; synchroniczny import z odpowiedzią `application/x-ndjson` i identyfikatorem gotowego raportu w komunikacie `complete`. Wymaga łącznie `INTEGRATION:READ`, `INTEGRATION:UPDATE`, `PRODUCT:CREATE`, `PRODUCT:UPDATE`, `CAR_BRAND:CREATE`, `CAR_MODEL:CREATE`, `CAR_GENERATION:CREATE`.
- `GET /imports/bolma/products/report/latest` — pobranie najnowszego gotowego raportu ze wspólnego katalogu Bolmy, `INTEGRATION:READ`. Wybór według daty modyfikacji pliku XLSX. Brak plików daje 404.
- `GET /imports/bolma/products/report/:importId` — raport konkretnego przebiegu Bolmy, `INTEGRATION:READ`; identyfikator UUID z komunikatu `complete`.

Nie ma kolejki ani automatycznych ponowień. Wspólna blokada Redis w `../bolma/bolma.lock.ts` z odnawianą dzierżawą koordynuje importy Bolmy i Optimy z publikacją produktów w Bolmie, również między instancjami API. Utrata blokady przerywa import przed kolejnym rekordem. Każde potwierdzenie rozpoczyna nowy przebieg, a identyfikator i nazwę pliku generuje backend. Frontend nie przechowuje identyfikatorów raportów ani historii w localStorage.

## Katalog pojazdów

Przycisk „Synchronizuj” uruchamia oba etapy pod wspólną blokadą Redis. Najpierw importer sprawdza odczyt produktów źródłowych i waliduje stały katalog, potem synchronizuje marki, modele i generacje w jednej transakcji `Serializable` z limitem 120 sekund. Dopiero po jej zatwierdzeniu odczytuje aktualne słowniki i zapisuje produkty. Błąd synchronizacji pojazdów wycofuje cały etap wraz z audytem i zatrzymuje import produktów. Utrata połączenia lub blokady jest sprawdzana także podczas synchronizacji pojazdów, przed zatwierdzeniem transakcji. Błąd późniejszego produktu nie cofa zatwierdzonego katalogu.

Import korzysta ze stałego katalogu pojazdów dostarczonego 24.11.2026 w `../bolma/constants/vehicleCatalog.constants.ts`. Walidację i normalizację zapewnia `../bolma/vehicleCatalog.ts`. Aktualizacja tego katalogu wymaga zmiany danych stałych. Przed zapisem sprawdzane są długości nazw, zakresy lat, duplikaty pełnych wpisów i kompletność przypisania źródeł.

Dopisywane są tylko brakujące aktywne marki, modele i dokładne zakresy generacji po normalizacji nazw. Istniejące dane nie są usuwane, przemianowywane ani scalane; usunięte logicznie wpisy pozostają bez zmian. Niejednoznaczne istniejące marki, modele lub generacje przerywają transakcję. Nowe wpisy otrzymują audyt bieżącego użytkownika w tej samej transakcji.

Warianty silnika, nadwozia i wyposażenia pozostają w nazwach modeli. Tylko identyczna marka, pełny model i dokładny zakres lat są jednym wpisem; nakładające się zakresy pozostają osobnymi generacjami. Model bez początku produkcji nie tworzy generacji. Koniec `null` przy podanym początku oznacza brak końca w źródle. Wpis z modelem `null` tworzy wyłącznie markę. Oryginalne identyfikatory `id_kat`, tytuły i uwagi są zachowane w raporcie i służą do mapowania dopasowań produktów.

## Zasady zapisu produktów

Import obejmuje wyłącznie aktywne produkty (`status = 1`) z gałęzi `001001` i `001004` oraz ich parametry `products_2_params` o ID 1, 2, 4. Importer grupuje wpisy według przyciętego SKU. Z rekordu o najwyższym numerycznym ID pobiera dane wspólne, a z całej grupy zbiera unikalne dopasowania. Pierwsze dopasowanie z najnowszego rozpoznanego wpisu jest główne. Każdy wpis zachowuje własne ID Bolmy i ID kategorii, także gdy brakuje mapowania pojazdu. Jedna kategoria historyczna może wskazywać kilka pojazdów.

Postęp i raport liczą jeden wynik na SKU. Wiersze bez SKU są pomijane i raportowane osobno. Raport zawiera wszystkie ID źródłowe oraz ostrzeżenia o rozbieżnościach danych wspólnych. Zmiany powiązań istniejącego SKU wymagają weryfikacji i są raportowane jako konflikt.

Nowe produkty mają `isLegacy = true` jako informację o pochodzeniu i importowaną wersję treści. Ręczna edycja zachowuje tę flagę, zwiększając wersję; dzięki istniejącemu wymaganiu wersji 0 kolejne importy nie nadpisują ręcznych zmian. Mapowane są nazwa, długość w cm, waga w kg, lokalizacja, dział i dopasowania do istniejącego katalogu pojazdów. Parametr długości całkowitej ma pierwszeństwo. Nieznany dział/kategoria daje ostrzeżenie; niejednoznaczny słownik lub niepoprawne dane dają błąd rekordu.

Istniejące aktywne legacy o importowanej wersji treści mogą otrzymać wyłącznie pustą nazwę oraz brakującą lub niepoprawną (<= 0) długość/wagę. Produkty ręcznie edytowane w panelu (wersja treści większa od 0), usunięte i niejednoznaczne SKU pozostają bez zmian. Import nie usuwa rekordów, nie zmienia źródła, nie pobiera cen, stanów, zdjęć ani ofert.

Produkt, dopasowania, wpisy Bolmy, ich powiązania i audyt bieżącego użytkownika zapisują się w jednej transakcji `Serializable`. Cały import nie jest jedną transakcją. Błąd rekordu nie blokuje pozostałych, a przerwanie nie cofa wcześniejszych zapisów. Nie należy równocześnie zmieniać SKU ani słowników w panelu.

## Raport Bolmy i przerwania

Jeden XLSX zawiera arkusze produktów: INFO (utworzone, uzupełnione i istniejące produkty), WARNING (pominięcia, konflikty i uwagi do danych), ERROR (błędy rekordów i przerwanie przebiegu). Arkusze zawierają podsumowanie, identyfikatory, SKU, parametry i zmiany przed/po, mają filtry, zamrożone nagłówki i kolorystykę poziomów. Ostrzeżenie może dotyczyć produktu zapisanego poprawnie. Dodatkowe arkusze `Katalog pojazdów`, `Marki`, `Modele`, `Generacje` i `Źródła pojazdów` zawierają wynik etapu, liczbę utworzonych i istniejących wpisów, ich identyfikatory, pełne mapowanie kategorii źródłowych i uwagi. Jeżeli etap pojazdów nie został zatwierdzony lub nie zapisano jego wyniku w dzienniku, podsumowanie wskazuje to jawnie, a szczegóły błędu są w ERROR. Liczniki INFO/WARNING/ERROR dotyczą wyłącznie produktów.

Raport oraz dziennik JSONL są zapisywane w `UPLOADS_ROOT_PATH/imports/bolma/`. Dziennik jest opróżniany na dysk po każdym rekordzie produktu oraz po zatwierdzeniu całego etapu pojazdów. Wyniki pojazdów i mapowania zapisujemy w dzienniku przed rozpoczęciem zapisu produktów. Gotowy XLSX trafia na docelową ścieżkę dopiero po zamknięciu całego pliku. Nie jest publicznym uploadem. Aplikacja nie usuwa żadnych raportów ani dzienników. Starsze pliki są dostępne administracyjnie przez FTP; panel udostępnia raport bieżącego przebiegu i najnowszy gotowy XLSX. Dzienniki JSONL, pliki .part i podkatalogi nie biorą udziału w wyborze najnowszego raportu. Należy uwzględnić pliki w polityce miejsca i kopii zapasowych. Instancje API muszą współdzielić ten katalog przy pracy na wielu serwerach.

Modal blokuje zamknięcie i nawigację podczas żądania. Frontend i odpowiedź serwera nie mają limitu czasu importu; reverse proxy/load balancer musi dopuszczać odpowiednio długie żądania. Utrata połączenia przerywa przetwarzanie przed kolejnym rekordem i finalizuje raport dotychczasowych zapisów. Po komunikacie `complete` modal automatycznie pobiera raport tego przebiegu i udostępnia przycisk ponownego pobrania. Osobny przycisk pobiera najnowszy gotowy raport Bolmy niezależnie od przeglądarki i autora importu. Podczas trwającego importu może to być raport poprzedniego przebiegu. Przy twardym zatrzymaniu procesu dziennik może pozostać bez podsumowania i bez XLSX; wymaga wtedy sprawdzenia administracyjnego. Nie należy w takiej sytuacji zakładać, że nie dokonano zapisów.

Frontend korzysta ze wspólnego `ImportDetailsDialog` dla Bolmy i Optimy. Oba źródła mają ten sam układ, pasek postępu, liczniki produktów, potwierdzenie i pobieranie raportów. Treści i zakres zmian pozostają we frontendowym `imports.content.ts`, a parametry techniczne pochodzą z API. Pobieranie używa `api/files/download.ts`: `ImportsApiClient.downloadReport` zwraca `DownloadedFile`, a komponent wywołuje `saveDownloadedFile`. Klient API nie wykonuje operacji na DOM.

## Wspólny streaming

Kontroler obu importów korzysta z globalnego helpera `shared/utils/ndjsonStream.ts`. Helper obsługuje nagłówki NDJSON, timeout odpowiedzi, rozłączenie, heartbeat co 15 sekund, pomijanie pośrednich aktualizacji przy przepełnieniu bufora i sprzątanie listenerów oraz timera. Serwisy otrzymują tylko callbacki `isDisconnected` i `onProgress`; nie zależą od Expressa. Wspólny `ProductImportEvent` opisuje komunikaty `progress`, `heartbeat`, `complete` i `error`.

Bolma wysyła etapy `loading`, `vehicles`, `updating`, `reporting`. W `vehicles` wartości `processed/total` dotyczą sprawdzonych wpisów katalogu pojazdów, a pasek pokazuje postęp tego etapu. Są to aktualizacje robocze trwającej transakcji; wynik katalogu zostaje zatwierdzony dopiero po jej zakończeniu. W `updating` i `reporting` wartości dotyczą produktów. Liczniki `created/updated/existing/skipped/conflict/error` zawsze dotyczą produktów i rosną po trwałym zapisie wyniku do dziennika. `complete` zawiera końcowy wynik produktów i identyfikator raportu gotowego do pobrania. Optima korzysta z tego samego protokołu, z etapami `loading`, `updating`, `reporting`.

Globalny frontendowy helper `api/streams/readNdjsonStream.ts` składa fragmenty tekstu, dzieli komunikaty po znakach nowej linii, ogranicza wielkość linii i zamyka czytnik. `api/imports/productImportStream.ts` waliduje zdarzenia Zodem, aktualizuje postęp i wymaga końcowego `complete`. Uruchomienie importu i pobranie raportu są osobnymi żądaniami. Identyfikator raportu pochodzi z bieżącego POST, więc automatyczne pobranie nie jest zależne od innego przebiegu.

## Synchronizacja Optimy

Osobny kafelek Optimy w panelu uruchamia aktualizację danych istniejących produktów. Przycisk importu i endpoint wymagają `INTEGRATION:READ`, `INTEGRATION:UPDATE` i `PRODUCT:UPDATE`. Import nie tworzy produktów. Pobiera aktywne SKU z MySQL Bolmy i ogranicza je do istniejących, aktywnych produktów legacy o `contentVersion = IMPORTED` w Behemocie. Następnie odczytuje aktywne towary Optimy partiami po 500 SKU, dopasowując po przyciętym `Twr_Kod`. Nie stosuje alternatywnego dopasowania po numerze katalogowym i nie wybiera przypadkowego wpisu przy duplikatach towaru lub ceny.

Mapowanie w `mapper/optimaProduct.mapper.ts`:

| Pole produktu | Źródło Optimy |
| --- | --- |
| `customName` | `CDN.Towary.Twr_Nazwa` |
| `price` | `CDN.TwrCeny.TwC_Wartosc`, `TwC_TwCNumer = 5`, `TwC_Typ = 2`, `TwC_Waluta = PLN` |
| `weight` | `Twr_WagaKG`, kg, do 3 miejsc po przecinku |
| `length` | `Twr_JMDlugCm`, cm |
| `width` | `Twr_JMSzerCm`, cm |
| `height` | `Twr_JMWysCm`, cm |

Poprawne, niepuste wartości zastępują dotychczasowe dane tych pól, zgodnie z zachowaniem dawnego importera BaseLinkera. Puste pola i zera pozostawiają obecne wartości i trafiają do ostrzeżeń. Brak ceny brutto w PLN z cennika 5 nie blokuje pozostałych pól i nie uruchamia przeliczania innej ceny. Nieprawidłowe dane (w tym zakres lub precyzja nieobsługiwana przez schemat produktu) dają błąd produktu bez zapisu i bez zaokrąglania. Każdy zapis i audyt użytkownika są jedną transakcją `Serializable`; przed zapisem ponownie sprawdzamy aktywność i wersję produktu. Import nie zmienia dopasowań, statusu legacy, wersji treści ani źródłowej bazy Optimy.

### Połączenie

`config/optima.database.ts` używa sterownika `mssql` i leniwie otwieranej puli, zamykanej przy zakończeniu API. Zmienne są w `.env.example` i lokalnym `.env`:

- `OPTIMA_SQL_HOST`, `OPTIMA_SQL_PORT` (domyślnie 1433), `OPTIMA_SQL_DATABASE` — adres TCP i baza firmowa.
- `OPTIMA_SQL_USERNAME`, `OPTIMA_SQL_PASSWORD` — logowanie SQL kontem z dostępem do odczytu wymaganych tabel.
- `OPTIMA_SQL_CONNECT_TIMEOUT_MS` (5000), `OPTIMA_SQL_REQUEST_TIMEOUT_MS` (30000).
- `OPTIMA_SQL_ENCRYPT` (true), `OPTIMA_SQL_TRUST_SERVER_CERTIFICATE` (false) — ustawienia TLS.

W przypadku instancji nazwanej należy podać jej rzeczywisty port TCP. Brak ustawień Optimy nie blokuje startu aplikacji; kafelek wskazuje brak konfiguracji. Poświadczenia nie są zwracane do frontendu. Brak dostępu do Bolmy uniemożliwia ustalenie zakresu synchronizacji Optimy.

### API, postęp i raporty

- `GET /imports/optima/status` — status połączenia dla zalogowanego użytkownika (kafelek pulpitu). Wykonuje `SELECT 1` przez istniejącą pulę SQL Server, korzystając z jej limitów czasu połączenia i zapytań. Zwraca 200 i `status: ok` lub 503 i `status: error`, bez ujawniania danych dostępowych; brak konfiguracji oznacza niedostępność.
- `GET /imports/optima/configuration` — konfiguracja bez sekretów i bez łączenia się z SQL Server, `INTEGRATION:READ`.
- `POST /imports/optima/products` — `{ confirmed: true }`, wymaga `INTEGRATION:READ`, `INTEGRATION:UPDATE`, `PRODUCT:UPDATE`. Odpowiedź `application/x-ndjson`.
- `GET /imports/optima/products/report/latest` — najnowszy gotowy XLSX, `INTEGRATION:READ`.
- `GET /imports/optima/products/report/:importId` — raport konkretnego przebiegu, `INTEGRATION:READ`; identyfikator UUID z komunikatu `complete`.

Strumień POST przekazuje obiekty JSON rozdzielone znakiem nowej linii. `progress` zawiera etap (`loading`, `updating`, `reporting`), `total`, `processed` i liczniki wyników. `processed` rośnie dopiero po zapisaniu wyniku produktu do trwałego dziennika. Postęp jest wysyłany maksymalnie co 200 ms oraz na granicach etapów. `updated` liczy faktycznie zmienione produkty; `existing` oznacza brak zmian. Co 15 sekund serwer wysyła `heartbeat`. Kod HTTP 200 oznacza otwarcie strumienia; wynik przebiegu określa dopiero `complete.summary`, a `error` oznacza niepowodzenie zakończenia lub raportowania.

Oba importy wykorzystują adapter fetch istniejącego klienta Axios (sesja cookie i wspólna obsługa błędów), odczytują podzielone na fragmenty komunikaty i walidują je Zodem. Pasek shadcn/Base UI pokazuje postęp przetwarzania oraz osobne liczniki. Etap raportowania pozostaje widoczny aż do otrzymania `complete`. Raport konkretnego przebiegu jest wtedy pobierany automatycznie; błąd pobrania ma osobny komunikat i przycisk ponowienia. Pobrany raport nie jest wybierany przez „latest”, więc inny przebieg nie podmieni pliku.

Wspólny `ProductImportReport` zapisuje raporty Optimy i dzienniki w `UPLOADS_ROOT_PATH/imports/optima/`, z datą Europe/Warsaw i UUID w nazwie. XLSX zawiera arkusze INFO, WARNING i ERROR, podsumowanie, identyfikatory, SKU, parametry oraz dane przed/po. Dopiero zamknięty plik `.part` jest przemianowany na `.xlsx`. Dzienniki i pliki częściowe nie są zwracane przez endpointy pobierania. Raporty są zachowywane, tak jak w Bolmie.

Rozłączenie przeglądarki lub utrata blokady zatrzymuje przebieg przed następnym produktem; dotychczasowe zapisy pozostają w bazie, a raport jest finalizowany. Przeglądarka blokuje zamknięcie modalu i nawigację podczas importu. Brak automatycznego ponawiania POST. Twarde zatrzymanie procesu może pozostawić sam dziennik bez gotowego XLSX. Wszystkie instancje API muszą współdzielić katalog raportów.

Reverse proxy musi przepuszczać długie odpowiedzi bez buforowania i transformacji treści. Serwer ustawia `X-Accel-Buffering: no`, `Cache-Control: no-store, no-transform`, wyłącza limit czasu odpowiedzi i wysyła heartbeat. Konfiguracja proxy/load balancera musi respektować te wymagania; bez tego frontend może otrzymać postęp dopiero po zakończeniu.
