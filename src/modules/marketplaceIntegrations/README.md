# Integracje marketplace

## Struktura modułu

Moduł `marketplaceIntegrations` jest podzielony według odpowiedzialności. Nie tworzymy folderu dla każdej operacji ani pustych modułów na przyszłość.

```text
marketplaceIntegrations/
├── accounts/
│   ├── accounts.controller.ts
│   ├── accounts.service.ts
│   ├── repositories/accounts.repository.ts
│   ├── types/accounts.types.ts
│   ├── schemas/accounts.schema.ts
│   ├── docs/accounts.docs.js
│   └── adapters/
│       ├── allegro/               # konfiguracja konta, GET /me i oAuth/
│       ├── erli/
│       ├── emag/
│       └── prestashop/
├── offers/
│   ├── offers.controller.ts
│   ├── offers.service.ts
│   ├── repositories/offers.repository.ts
│   ├── types/offers.types.ts
│   ├── access/offers.access.ts
│   ├── docs/offers.docs.js
│   └── adapters/
│       ├── allegro/              # adapter, klient API i schematy ofert
│       ├── erli/
│       ├── emag/
│       └── prestashop/
├── providers/
│   ├── allegro/                  # wspólne błędy, parser odpowiedzi i oAuth/
│   ├── erli/                     # wspólne błędy i parser odpowiedzi
│   ├── emag/
│   ├── prestashop/
│   ├── schemas/apiBaseUrl.schema.ts
│   └── types/marketplaceConnection.types.ts
├── routes/                       # rejestracja istniejących adresów URL
│   ├── accounts.routes.ts
│   ├── offers.routes.ts
│   └── allegro.routes.ts         # tylko OAuth
├── types/marketplaceAdapter.types.ts
└── marketplaceAdapter.factory.ts
```

`accounts` odpowiada za dodawanie, konfigurację, odczyt, sprawdzanie połączenia, ponowną autoryzację i usuwanie kont. `offers` odpowiada za operacje na ofertach i ich powiązania z lokalnymi produktami. `providers` zawiera mechanizmy dostawców wspólne dla tych obszarów. `orders` dołożymy wraz z rzeczywistą obsługą zamówień.

Pliki tras pozostają na poziomie modułu, ponieważ loader wyprowadza prefiks URL z położenia pliku. Kontrolery należą do obszarów. Dzięki temu reorganizacja nie zmienia adresów `/marketplace-integrations`, endpointu synchronizacji ani callbacku OAuth. Loader i generator OpenAPI pomijają segment `routes`.

## Adaptery i klienci API

Jedna funkcja `createMarketplaceAdapter(channel)` wybiera zestaw adapterów kanału. Zwraca `accounts: MarketplaceAccountsAdapter` oraz opcjonalne `offers: MarketplaceOffersAdapter`. Interfejsy operacji należą do odpowiednich obszarów; interfejs na poziomie modułu tylko je zestawia.

- Adapter kont implementuje `prepareConfiguration(input, integrationId)` i `checkConnection(context)`.
- Adapter ofert implementuje `getListings(context, options)`. Obsługują go Allegro, ERLI, eMAG i PrestaShop.
- Każdy obszar ma własne implementacje adapterów, jawne metody klienta HTTP i schematy odpowiedzi w `adapters/<channel>/`. Allegro ma osobne `AllegroAccountsApiClient.getUser()` i `AllegroOffersApiClient.getOffers()`.
- `providers/<channel>/` współdzieli obsługę błędów i parsowanie odpowiedzi, ale nie jest uniwersalnym klientem HTTP. Każde żądanie pozostaje jawne w kliencie właściwego obszaru, z timeoutem 10 sekund i `redirect: 'error'`.
- Proces podłączenia konta Allegro jest w całości w `accounts/adapters/allegro/oAuth/`: kontroler, `AllegroOAuthService`, stan sesji, adres autoryzacji i wymiana kodu przez `AllegroOAuthApiClient`. Kontroler zleca zapis konta `MarketplaceAccountsService`.
- Wspólny `providers/allegro/oAuth/allegroAccessToken.provider.ts` udostępnia `AllegroAccessTokenProvider.withAccessToken()`. Pobiera ważny token, odświeża go przez `AllegroTokenApiClient`, zapisuje nową parę i ponawia operację raz po HTTP 401. Nie zależy od serwisu, klienta ani schematów procesu podłączania konta. Konta, oferty i przyszłe obszary korzystają z tego samego providera.
- Wymiana kodu i refresh mają osobne jawne żądania HTTP. Współdzielą schemat odpowiedzi tokenu oraz `parseAllegroTokenResponse()` w providerze, aby zachować jednakową obsługę błędów endpointu tokenów.
- Kontekst połączenia jest wspólnym typem z `providers/types/`. Dane dostępowe dotyczą konkretnego konta; nie tworzymy globalnego adaptera z tokenem kanału.
- Wspólna walidacja danych połączenia należy do `providers/<channel>/<channel>Connection.schema.ts`: `AllegroConnectionSchema`, `ErliConnectionSchema`, `EmagConnectionSchema` i `PrestashopConnectionSchema`. Te pliki zawierają wyłącznie schematy połączenia, bez odpowiedzi API. Korzystają z nich konfiguracja kont i odczyt danych istniejącego połączenia; w Allegro odczyt i odświeżanie tokenu pozostają w providerze OAuth. Normalizacja adresu `/api/` PrestaShop jest częścią jego schematu połączenia.
- Schemat konta pozostaje w `accounts`, gdy opisuje osobny kontrakt: ERLI przyjmuje `token`, mapowany na `apiKey` wspólnego połączenia, a Allegro rozszerza dane połączenia o pola autoryzacji i wymiany kodu. eMAG i PrestaShop przy konfiguracji przyjmują dokładnie dane połączenia, więc korzystają z właściwego schematu bez pliku z samym aliasem. Schematy odpowiedzi kont i ofert pozostają przy tych operacjach. Wspólny znacznik błędu eMAG `isError` opisuje `EmagResponseSchema` w `providers/emag/emag.response.ts`, używany także przez schemat odpowiedzi ofert.
- Zaszyfrowane pola oraz surowe odpowiedzi dostawców nie trafiają do panelu i audytu. Zróżnicowane `settings` są walidowane schematami właściwego dostawcy.

Wspólny model `MarketplaceIntegration` przechowuje konta, a `ProductExternalListing` powiązania i podstawowe dane ofert bez kopiowania ich treści. Repozytorium kont obsługuje dane kont, a repozytorium ofert powiązania produktów. Operacje ofert korzystają z repozytorium kont do odczytu konfiguracji i zapisu diagnostyki przebiegu. Bolma i Optima pozostają niezależnym modułem `imports`.

## Synchronizacja ofert

`POST /marketplace-integrations/:id/listings/synchronize` wymaga `INTEGRATION:UPDATE` i `PRODUCT:UPDATE`. `MarketplaceOffersController` używa wspólnego `createNdjsonStream`, a `MarketplaceOffersService` wybiera `createMarketplaceAdapter(channel).offers`. Brak adaptera ofert daje HTTP 400 przed rozpoczęciem strumienia.

Adapter Allegro pobiera `GET /sale/offers` stronami po 1000 pozycji i mapuje je na wspólny kontrakt: `externalId`, `externalReference`, `externalUrl`, `publicationStatus`, `totalCount` i `nextOffset`. Brak sygnatury daje `externalReference = null`. Odczyt uwzględnia wszystkie statusy publikacji. Stronicowanie pozostaje odpowiedzialnością adaptera; serwis przekazuje offset, nie wymusza wielkości strony.

Adapter ERLI pobiera [POST /products/_search](https://erli.pl/svc/shop-api/doc/reference/#/product/post_products__search) stronami po 200 pozycji, bez filtra statusu. Żąda tylko pól używanych do powiązań i metadanych. `externalId` zachowuje identyfikator używany w API ERLI, a `externalReference` pochodzi wyłącznie z `sku`; brak SKU trafia do wspólnego podsumowania pominięć. `marketplaceId` służy do paginacji i linku publicznego. Sortowanie rosnąco po tym unikalnym ID pozwala przekazywać ostatnie `marketplaceId` jako `pagination.after` przez istniejące `nextOffset` / `offset`. Adapter sprawdza rosnącą kolejność ID. Pełna strona wymaga pobrania kolejnej, również gdy ta okaże się pusta.

ERLI nie zwraca łącznej liczby wyników. `totalCount` adaptera i `total` postępu mogą więc mieć wartość `null`. Panel pokazuje wtedy nieokreślony postęp i liczbę przetworzonych ofert. Po pomyślnym zakończeniu serwis ustawia `total = processed`; przerwany przebieg zachowuje nieznaną sumę. Allegro nadal podaje pełną liczbę ofert.

Status ERLI `active` mapujemy na `ACTIVE`, `inactive` na `INACTIVE`, a `null` na `UNKNOWN`; archiwizacja ma pierwszeństwo i daje `ENDED`. Status publikacji nie potwierdza dostępności zakupu ani stanu magazynowego. Dla niezarchiwizowanej oferty z niepustym `slug` adapter składa link `https://erli.pl/produkt/{slug},{marketplaceId}`. Synchronizacja działa na rynku bazowym sklepu, tak jak odczyt konta; nie wykonuje dodatkowych zapytań dla pojedynczych ofert.

Adapter PrestaShop pobiera wyłącznie [produkty](https://devdocs.prestashop-project.org/9/webservice/resources/products/), bez kombinacji i SKU wariantów. `GET /api/products` używa `display=[id,reference,active,state]`, `output_format=JSON`, `sort=[id_ASC]` i `limit=offset,200`. `id_shop` pochodzi z zapisanego `externalAccountId`, przekazanego przez kontekst połączenia; nie mieszamy produktów różnych sklepów w multistore. Klucz wymaga dodatkowego uprawnienia GET do zasobu `products`. Nie filtrujemy aktywności. `id` jest identyfikatorem oferty, a `reference` służy wyłącznie do dopasowania lokalnego SKU. Brak referencji, brak lokalnego SKU i konflikty obsługuje wspólne repozytorium.

PrestaShop również nie podaje sumy wyników: adapter zwraca `totalCount = null`, a pełna strona wymaga kolejnego zapytania. Pusta odpowiedź JSON `[]` jest normalizowana do pustej listy produktów. Produkt aktywny i zapisany (`active = 1`, `state = 1`) ma `publicationStatus = ACTIVE`; pozostałe mają `INACTIVE`. Dla aktywnego produktu adapter przygotowuje adres `index.php?controller=product&id_product={id}` względem adresu sklepu, zachowując ewentualny podkatalog. Nieaktywne i tymczasowe produkty nie dostają linku publicznego. Stan magazynowy i możliwość zamawiania nie zmieniają statusu publikacji. Usunięcie produktu z PrestaShop nie usuwa automatycznie lokalnego powiązania.

Adapter eMAG pobiera [POST /product_offer/read](https://marketplace-api.emag.ro/api-doc#operation/readProductOffers) stronami po 100 ofert, bez filtra statusu. `currentPage` i `itemsPerPage` są na głównym poziomie JSON, bez opakowania `data`; offset musi wskazywać początek strony. Identyfikator `id` zapisujemy jako `externalId`, a `part_number` jako referencję do lokalnego SKU. `part_number_key` identyfikuje produkt katalogowy eMAG i służy wyłącznie do linku publicznego. Nie używamy jako SKU identyfikatora oferty ani klucza katalogowego. eMAG usuwa spacje, przecinki i średniki z `part_number`; dopasowanie pozostaje dokładne i nie przekształca lokalnych SKU.

Status eMAG `1` daje `ACTIVE`, `0` daje `INACTIVE`, a `2` (End of Life) daje `ENDED`. Aktywność nie potwierdza stanu magazynowego, zatwierdzenia dokumentacji ani możliwości zakupu. Jeśli odpowiedź zawiera `part_number_key`, link ma postać `https://www.emag.{ro|bg|hu}/product/pd/{part_number_key}/`; rynek pochodzi z konta. Jest to link produktu katalogowego, nie wybór konkretnej oferty sprzedawcy. Nie używamy pola `url`, które wskazuje stronę produktu w sklepie sprzedawcy. Brak klucza katalogowego daje `externalUrl = null`.

eMAG używa istniejącego kontraktu z `totalCount = null`, bez dodatkowego wywołania licznika. Pełna strona wymaga kolejnej, również pustej. Klient przed odczytem czeka 350 ms, co wraz ze wspólną przerwą między stronami ogranicza częstotliwość żądań pojedynczego przebiegu poniżej limitu trzech zapytań na sekundę. Równoległe przebiegi i inne operacje nadal współdzielą limit eMAG; HTTP 429 obsługuje wspólny serwis. Odpowiedź `isError = true` jest odrzucana przez provider przed walidacją listy wyników, także gdy nie zawiera `results`.

Oba odczyty eMAG (`product_offer/read` i `product_offer/count`) korzystają z `providers/emag/emag.retry.ts`. `withEmagReadRetry()` wykonuje pierwsze żądanie i maksymalnie trzy ponowienia po 1, 2 i 3 sekundach. Ponawia błędy sieci, timeouty, nieprawidłowy JSON lub strukturę odpowiedzi, HTTP 408 i 5xx oraz odpowiedź z `isError = true`. Ostatnia nieudana próba zwraca bezpieczny błąd integracji. Każda próba tworzy nowy timeout 10 sekund; podczas synchronizacji ponawiana jest ta sama strona przed zapisem powiązań. HTTP 401/403 i pozostałe trwałe błędy 4xx nie są ponawiane. HTTP 429 trafia bez dodatkowego ponowienia do istniejącej obsługi limitów w serwisie synchronizacji; samo sprawdzenie połączenia zwraca ten błąd od razu. Mechanizm dotyczy wyłącznie odczytów, nie operacji zapisu.

`MarketplaceOffersRepository.linkListings()` zapisuje powiązania w transakcjach po 100 ofert. Dopasowanie jest dokładne po SKU i zewnętrznym identyfikatorze po przycięciu skrajnych spacji; w Allegro jest nim sygnatura `external.id`. Istniejące powiązania nie są przepinane; ich link, status publikacji i data importu są odświeżane przy kolejnym pobraniu. Brak produktu, brak SKU, niejednoznaczność i usunięte rekordy trafiają do podsumowania. Synchronizacja nie tworzy produktów ani nie zmienia danych na marketplace.

Udany import tworzy powiązanie ze statusem `SYNCED`, pozostawiając `lastSyncedContentVersion = null` i `lastSyncedAt = null`: pobranie oferty nie potwierdza wysłania treści. Status `PENDING` jest ustawiany jawnie dla oczekującej operacji, nie jest domyślną wartością modelu. Odświeżanie metadanych istniejących ofert nie nadpisuje ich statusu operacji ani wersji wysłanej treści.

Strumień emituje `progress`, `complete`, `heartbeat` i `error`. Podsumowanie zawiera liczniki i pierwsze 20 przykładów pominięć. Zapisy nowych powiązań oraz audyt produktu są zatwierdzane razem. Powtórzenie przebiegu nie dubluje istniejących ofert; nie usuwa też powiązań nieobecnych w pobranej liście. Paginacja offsetowa nie daje migawki konta z jednej chwili, dlatego pomijamy powtórzone ID.

Synchronizacja nie ma blokady równoległych przebiegów. Transakcje nadal chronią zapis i sprawdzają konto. Między stronami jest co najmniej 250 ms przerwy; po HTTP 429 serwis ponawia tę samą stronę maksymalnie trzy razy po 60, 120 i 180 sekundach. Rozłączenie przerywa kolejne operacje bez cofania wcześniej zatwierdzonych powiązań. Ostatni pomyślny przebieg aktualizuje `lastSuccessfulSyncAt`; niepowodzenie zapisuje bezpieczną diagnostykę.

## Podstawowe dane oferty

`ProductExternalListing` przechowuje `externalUrl` (opcjonalny link publiczny), `publicationStatus` (`UNKNOWN`, `INACTIVE`, `ACTIVATING`, `ACTIVE`, `ENDED`) oraz `lastImportedAt` (czas odczytu metadanych z marketplace, zapisany po zatwierdzeniu transakcji). Te pola nie potwierdzają zgodności ani wysłania treści produktu. Nowe powiązanie otrzymuje `syncStatus = SYNCED` jako wynik pobrania i powiązania; `lastSyncedAt` i `lastSyncedContentVersion` pozostają puste do rzeczywistego wysłania treści.

Link przygotowuje adapter. Allegro używa `https://allegro.pl/oferta/{id}` dla ofert aktywnych i zakończonych; szkice i oferty oczekujące na publikację mają `externalUrl = null`. Sam frontend nie składa linków z ID. Wszystkie dane pochodzą z dotychczasowego `GET /sale/offers`; nie wykonujemy dodatkowych zapytań dla poszczególnych ofert.

Metadane nowych powiązań oraz odświeżenia istniejących są zapisywane razem z audytem produktu. Sama zmiana daty importu nie tworzy kolejnego wpisu audytu. Starszy odczyt nie nadpisuje nowszej daty i metadanych, jeśli dwa przebiegi się nakładają. Konflikty SKU i usunięte powiązania pozostają bez zmian. Licznik `existing` w strumieniu odpowiada istniejącym powiązaniom uwzględnionym w odświeżeniu.

Migracja `20261204120000_external_listing_metadata` dodaje kolumny bez odgadywania danych historycznych: `publicationStatus = UNKNOWN`, a `externalUrl` i `lastImportedAt` pozostają puste do następnego importu. Należy wdrożyć migrację przed uruchomieniem API korzystającego z nowego klienta Prisma.

Widok produktu pokazuje status publikacji, datę importu i przycisk otwarcia dostępnego linku. Liczba aktywnych ofert wynika z `publicationStatus = ACTIVE`, a nie z obecności identyfikatora oferty. Zakończone oferty nadal pozostają powiązane z produktem.

## Pochodzenie produktu i status operacji

`Product.isLegacy` oznacza pochodzenie z importu. Zapis produktu ani edycja dopasowań nie usuwają tej informacji i nie przejmują zarządzania ofertami. Każda ręczna edycja produktu lub dopasowań zwiększa `contentVersion`, również dla produktów z importu. Istniejące importery nadal ograniczają aktualizacje do produktów z importu o wersji `0`, więc nie nadpisują produktów ręcznie edytowanych w panelu. Nie dodajemy kolejnej flagi.

Widoki produktów i ofert nie mają komunikatów ani warunków zależnych od legacy. `ProductIntegrations` otrzymuje tylko oferty i wariant prezentacji. Pokazuje `PENDING` tylko na podstawie jawnego statusu operacji, a dla poprawnie pobranych powiązań bez wysłanej wersji treści pokazuje „Pobrano / powiązano”. Zmiana lokalnej wersji nie udaje zlecenia synchronizacji.

Migracja `20261204140000_decouple_legacy_and_listing_sync` usuwa zależność ograniczenia wersji od flagi pochodzenia, pozostawiając wymóg nieujemnej wersji. Usuwa też domyślne `PENDING` i naprawia poprzedni domyślny status wyłącznie dla aktywnych powiązań z zapisaną datą importu i bez wysłanej wersji treści. Nie uzupełnia wersji wysłanej treści, daty jej synchronizacji ani historycznej flagi pochodzenia na podstawie domysłów. Wymaga wdrożenia przed zapisem edytowanego produktu z importu.

## Frontend

W `api/marketplaceIntegrations/` i `types/marketplaceIntegrations/` pozostaje podział na `accounts` i `offers`. Katalog stron jest prostszy: strona integracji i jej komponenty, bez odtwarzania podziału backendu:

- `pages/integrations/marketplace/MarketplaceIntegrationsPage.tsx` zawiera stronę integracji.
- `pages/integrations/marketplace/components/` zawiera szczegóły konta, synchronizację ofert, logo i formularze konfiguracji dostawców. Formularze zachowują katalogi `allegro`, `erli`, `emag` i `prestashop`.
- `api/marketplaceIntegrations/accounts/` zawiera klienta kont i klientów konfiguracji poszczególnych platform, a `offers/` klienta synchronizacji i czytnik zdarzeń NDJSON oparty na istniejącym `readNdjsonStream`.
- `types/marketplaceIntegrations/accounts/` i `offers/` zawierają kontrakty swoich obszarów; wspólny schemat URL jest w `providers/`.

Frontend nie ma fabryki adapterów i nie komunikuje się bezpośrednio z API dostawców. Adres strony `/integrations/marketplace`, klucze cache zapytań i zachowanie formularzy pozostają bez zmian.

## Dodawanie kolejnych operacji

Operację konta lub oferty dodaj do istniejącego obszaru, bez osobnego folderu operacji. Kontrakt adaptera umieść w typach tego obszaru, implementację i metodę klienta w jego `adapters/<channel>/`, a mechanizmy wspólne dostawcy w `providers/<channel>/`.

Przy dodawaniu obsługi ofert kolejnego dostawcy zaimplementuj `MarketplaceOffersAdapter` i dodaj jego instancję jako `offers` w istniejącej fabryce. Nie zmieniaj wspólnego serwisu ani frontendu, jeżeli kontrakt i przebieg pozostają takie same. Nie dodawaj metod na zapas, pustych implementacji ani wspólnej klasy bazowej.

## Konfiguracja Allegro

- Integracja realizuje [Authorization Code flow](https://developer.allegro.pl/tutorials/uwierzytelnianie-i-autoryzacja-zlq9e75GdIR). Formularz wymaga adresu API, `clientId` i `clientSecret` konkretnej integracji. Dane aplikacji nie pochodzą ze środowiska serwera. Adresy OAuth pozostają w `AllegroOAuthApiClient`; nie ma osobnego pliku `allegro.config.ts`. Tak samo działa ponowna autoryzacja: dane należy wprowadzić w formularzu, nie odsyłamy zapisanych sekretów do panelu.
- Obsługujemy produkcję. Formularz wymaga bazowego adresu API, zapisywanego w istniejącym `baseUrl`. Frontend i backend korzystają ze wspólnej dla integracji walidacji adresu HTTPS, bez danych logowania, query i fragmentu. Nie ograniczamy adresu do jednego hosta. Endpointy OAuth są stałymi dostawcy pod `https://allegro.pl/auth/oauth/`, bez zmiennych URL Allegro w `.env`.
- W Allegro Developer zarejestruj aplikację z dostępem do przeglądarki i Authorization Code. Wpisz dokładnie Redirect URI pokazywany w formularzu. `AllegroOAuthService.getCallbackUrl()` buduje go z publicznego `PROD_API_URL` (w development: `DEV_API_URL` i `DEV_API_PORT`) oraz `/marketplace-integrations/allegro/callback`. Jeżeli reverse proxy wystawia backend pod prefiksem, np. `/api`, uwzględnij go w `PROD_API_URL`. Domyślny adres lokalny to `http://localhost:4000/marketplace-integrations/allegro/callback`.
- `GET /marketplace-integrations/allegro/configuration` wymaga jednocześnie `INTEGRATION:CREATE` i `INTEGRATION:UPDATE` i zwraca wyłącznie Redirect URI. Nie ujawnia danych aplikacji ani tokenów.
- `POST /marketplace-integrations/allegro/authorize` przyjmuje `{ "baseUrl": "https://api.allegro.pl/", "clientId": "...", "clientSecret": "..." }` i wymaga jednocześnie `INTEGRATION:CREATE` i `INTEGRATION:UPDATE`. Opcjonalne `integrationId` rozpoczyna ponowną autoryzację istniejącej integracji. Zwraca `authorizationUrl`, pod który frontend przekierowuje przeglądarkę. Wspólny endpoint `POST /marketplace-integrations/ALLEGRO` jest odrzucany, aby nie omijać weryfikacji stanu OAuth.
- Serwer generuje losowy `state`. Zaszyfrowany stan w istniejącym Redisie zawiera konfigurację, dane aplikacji, serwerowy Redirect URI, skrót sesji i ID użytkownika, wygasa po 10 minutach i jest konsumowany atomowo tylko raz. Do Allegro wysyłamy Client ID, `prompt=confirm` oraz zakresy `allegro:api:profile:read` i `allegro:api:sale:offers:read`, potrzebne do odczytu konta i listy ofert. Client Secret pozostaje na backendzie. Uprawnienia do edycji ofert i obsługi zamówień dodaj dopiero wraz z ich obsługą.
- `GET /marketplace-integrations/allegro/callback` wymaga tej samej zalogowanej sesji. Middleware w `allegro.routes.ts` wymaga zalogowania oraz obu uprawnień: `INTEGRATION:CREATE` i `INTEGRATION:UPDATE`, tak samo jak dla pozostałych endpointów Allegro. Brak sesji zwraca HTTP 401, a brak któregokolwiek uprawnienia HTTP 403, przed wykonaniem callbacku. Obsługuje odmowę zgody, błędny/wygasły stan, powtórzenie callbacku, duplikat i błędy dostawcy. Po operacji zwraca `303` do listy integracji z bezpiecznym komunikatem. `trafficLogger` działa bez specjalnych wyjątków dla Allegro.
- Kod wymieniamy natychmiast na tokeny (kod Allegro jest ważny tylko 10 sekund). Token endpoint otrzymuje POST z formularzem URL-encoded i nagłówkiem Basic z Client ID oraz Client Secret podanymi w formularzu. Żądanie ma limit 10 sekund i nie śledzi przekierowań. Surowe błędy Allegro nie trafiają do panelu ani logów.
- Tożsamość sprzedawcy pochodzi z [GET /me](https://developer.allegro.pl/documentation/#operation/meGET): `id` zapisujemy w `externalAccountId`, a `login` w `name` i `externalUsername`. Jedno konto jest jedną integracją. Tworzenie korzysta ze wspólnego serwisu, audytu i kontroli duplikatów. Ponowne połączenie wymaga tego samego ID sprzedawcy, zachowuje lokalne ID integracji, oferty i `isEnabled`.
- Client ID zapisujemy w `encryptedApiKey`, a Client Secret w `encryptedPassword`, przez istniejące AES-GCM z kontekstami `marketplace:<id>:encryptedApiKey` i `marketplace:<id>:encryptedPassword`. Tokeny są szyfrowane analogicznie w `encryptedAccessToken` i `encryptedRefreshToken`. Termin ważności jest liczony z `expires_in`. Odpowiedzi panelu i audyt nie zawierają sekretów ani szyfrogramów.
- Operacje zapisanej integracji przechodzą przez `AllegroAccessTokenProvider.withAccessToken(integrationId, operation)`. Metoda pobiera aktualną konfigurację i token przez prywatne `getAccessToken()`, a właściwe żądanie do API wykonuje po zwolnieniu blokady. `checkConnection` korzysta z niej do `GET /me`; kolejne operacje adaptera powinny używać tej samej metody. Pierwsze pobranie konta po wymianie kodu odbywa się przed utworzeniem rekordu i korzysta bezpośrednio z nowo otrzymanego tokenu.
- `getAccessToken()` używa istniejącego `MarketplaceAccountsRepository.withTokenRefreshLock()`. Transakcja blokuje rekord przez `SELECT ... FOR UPDATE`, po czym `findForTokenRefresh()` ponownie odczytuje konfigurację. Jeśli access token jest ważny dłużej niż 60 sekund i nie jest tokenem odrzuconym przez API, zostaje użyty ponownie. W przeciwnym razie provider tokenu odszyfrowuje Client ID, Client Secret i refresh token, wywołuje `AllegroTokenApiClient.refreshTokens()` i zapisuje zaszyfrowaną nową parę wraz z `accessTokenExpiresAt` przez `updateTokens()` w tej samej transakcji. Blokada działa między procesami API/workera oraz serializuje zapis z ponowną autoryzacją i usuwaniem. Limit oczekiwania na blokadę wynosi 10 sekund, transakcji 25 sekund, a pojedynczego żądania HTTP 10 sekund. Dzięki temu oczekiwanie na blokadę pozostawia czas na refresh i zapis przed końcem transakcji.
- Wyłącznie `401` z właściwego API uruchamia jedną próbę uzyskania nowego tokenu i jedno ponowienie operacji. Provider tokenu przekazuje poprzednio odrzucony token do `getAccessToken()`: jeśli inny proces wymienił go wcześniej, używana jest aktualna wersja. Błędy endpointu tokenów i ponowionego żądania nie uruchamiają kolejnego refreshu. `403`, `429`, błędy sieci i serwera nie są podstawą do automatycznego ponowienia.
- `AllegroTokenApiClient.refreshTokens()` wykonuje POST pod `/auth/oauth/token` z `grant_type=refresh_token` i Basic z danych aplikacji zapisanych na integracji. `invalid_grant` wymaga ponownego połączenia, a `invalid_client` sprawdzenia Client ID/Client Secret. Inne błędy zachowują dotychczasowe dane dostępowe i korzystają ze wspólnej diagnostyki. Surowe odpowiedzi OAuth nie są ujawniane. Odświeżanie jest częścią providera, bez osobnego endpointu ani zadania cyklicznego dla tokenów. Frontend daje sprawdzaniu połączenia 90 sekund na oczekiwanie na blokadę, refresh i jednorazowe ponowienie.
- Przycisk sprawdzania połączenia zachowuje wspólną diagnostykę `CONNECTED`/`ERROR`. Usuwanie korzysta ze wspólnej transakcji i usuwa lokalne dane aplikacji oraz tokeny; nie odwołuje zdalnie zgody Allegro. Brak zmian schematu Prisma i migracji.

## Konfiguracja ERLI

- `POST /marketplace-integrations/ERLI`, body: `{ "baseUrl": "https://erli.pl/svc/shop-api/", "token": "..." }`. Wymaga `INTEGRATION:CREATE`, zwraca `201` i bezpieczne dane konta. Inne pola body są odrzucane. Nie przesyłaj prefiksu `Bearer` ani białych znaków wewnątrz tokenu.
- Podczas dodawania konta adapter wywołuje [GET /me — pobierz mój sklep](https://erli.pl/svc/shop-api/doc/reference/#/shop/get_me). Zapisuje nazwę sklepu w `name` i `externalUsername`, identyfikator jako tekst w `externalAccountId`, status `CONNECTED` i `lastConnectionCheckAt`. W `settings` zapisuje zwalidowane `shopActive`, `scopes` i `markets`.
- Konto zachowuje domyślne środowisko `PRODUCTION`. Lista rynków nie wskazuje jednoznacznie rynku bazowego, więc nie ustawiamy arbitralnie pola `market`. `shopActive` z ERLI jest niezależne od lokalnego `isEnabled`; `CONNECTED` oznacza skuteczny odczyt danych konta.
- [ERLI wymaga klucza API w nagłówku Authorization: Bearer](https://erli.pl/svc/shop-api/doc/). Klient ma limit czasu 10 sekund, nie podąża za przekierowaniami i nie ujawnia tokenu ani surowej odpowiedzi w błędach. Odrzucony token zwraca lokalne `422`, bez wylogowywania użytkownika panelu; limit ERLI zwraca `429`.
- Przy błędzie API lub walidacji odpowiedzi nowe konto nie jest zapisywane. Ponowne dodanie tego samego sklepu odrzuca wspólna walidacja duplikatów.
- Repozytorium zwraca wyłącznie jawną projekcję bez sekretów. Odpowiedź API i log audytowy nie zawierają tokenu ani jego szyfrogramu.
- Frontend ma osobny formularz `components/erli/ErliConfigurationDialog.tsx`, korzystający ze wspólnych komponentów shadcn/ui. Formularze kolejnych dostawców mogą przyjmować inne dane; nie buduj jednego formularza z rosnącą liczbą warunkowych parametrów.
- Uprawnienie `INTEGRATION:CREATE` jest częścią wspólnej konfiguracji uprawnień. Nie dodajemy osobnej migracji danych dla jego przypisania; obowiązuje istniejący mechanizm seedowania i zarządzania rolami.
- Klienci HTTP frontendu są rozdzieleni: `src/api/marketplaceIntegrations/accounts/MarketplaceAccountsApiClient.ts` odpowiada za odczyt kont marketplace, sprawdzanie połączenia i usuwanie, `accounts/erli/ErliAccountsApiClient.ts` za operacje ERLI, `accounts/prestashop/PrestashopAccountsApiClient.ts` za operacje PrestaShop, a `src/api/imports/ImportsApiClient.ts` za operacje Bolmy. Kolejnych dostawców dodawaj w osobnych podfolderach.

## Konfiguracja PrestaShop

- `prestashopAccounts.apiClient.ts` zawiera jawne żądania endpointów. Wspólna funkcja `parsePrestashopResponse(response, schema)` w `prestashop.response.ts` sprawdza status HTTP, odczytuje JSON i waliduje go wskazanym schematem. `prestashop.errors.ts` zachowuje rozpoznane błędy HTTP, a pozostałe błędy połączenia, JSON i walidacji odpowiedzi zamienia na ogólny błąd integracji.
- `POST /marketplace-integrations/PRESTASHOP`, body: `{ "baseUrl": "https://sklep.pl", "apiKey": "..." }`. Wymaga `INTEGRATION:CREATE` i korzysta ze wspólnej fabryki, serwisu, szyfrowania i repozytorium. Klucz wymaga uprawnienia GET do zasobu `shops`.
- Każda instalacja ma swój adres, przechowywany w istniejącym polu `MarketplaceIntegration.baseUrl`, bez nowej zmiennej `.env`. Przyjmujemy adres sklepu (również w podkatalogu) lub kończący się na `/api/`. Zapisujemy znormalizowany adres API z końcowym ukośnikiem.
- Adapter pobiera `GET <baseUrl>shops?display=full&output_format=JSON&limit=1`. Zgodnie z ustaleniem wybieramy pierwszy zwrócony sklep, bez selektora multistore. Tak samo działa ponowne `checkConnection`; nie przypinamy odczytu do poprzednio zapisanego ID sklepu.
- Nazwa trafia do `name` i `externalUsername`, ID do `externalAccountId`, aktywność i ID grupy do zwalidowanych `settings`. `CONNECTED` oznacza poprawną autoryzację i odczyt; aktywność sklepu jest niezależna od lokalnego `isEnabled`.
- [Autoryzacja Webservice PrestaShop](https://devdocs.prestashop-project.org/9/webservice/tutorials/testing-access/) używa nagłówka Basic z kluczem jako nazwą użytkownika i pustym hasłem. Klucz nigdy nie trafia do URL-a. Dane i nazwa sklepu pochodzą z [zasobu shops](https://devdocs.prestashop-project.org/9/webservice/resources/shops/).
- Adres HTTPS jest ustawiany przez administratora, bez loginu, hasła, query i fragmentu. Klient korzysta ze zwykłego `fetch`, z limitem czasu 10 sekund i wyłączonym śledzeniem przekierowań, analogicznie do ERLI. Nie filtrujemy adresów IP ani nie obsługujemy DNS ręcznie; sklep może działać również w sieci wewnętrznej dostępnej dla backendu.
- Formularz `components/prestashop/PrestashopConfigurationDialog.tsx` jest oddzielny od ERLI. Wspólne szczegóły pokazują adres API oraz pozwalają sprawdzać połączenie i odświeżać dane. Wspólne usuwanie obejmuje również oferty PrestaShop.

## Konfiguracja eMAG

- `POST /marketplace-integrations/EMAG` przyjmuje `{ "baseUrl": "https://marketplace-api.emag.ro/api-3/", "market": "RO", "username": "konto@example.com", "password": "..." }`. Rynek jest wymagany i może mieć wartość `RO`, `BG` albo `HU`. Jedno żądanie sprawdza i zapisuje jedną integrację, zwracając HTTP 201 z jej bezpiecznymi danymi. Pozostałe rynki dodaje się osobno.
- Adaptery, klienci API i schematy operacji eMAG należą do `accounts/adapters/emag/` i `offers/adapters/emag/`. Wspólna walidacja połączenia jest w `providers/emag/emagConnection.schema.ts`, a znacznik `isError` w `providers/emag/emag.response.ts`, obok parsera odpowiedzi. Oba obszary korzystają z tej samej walidacji danych dostępowych, bez zależności ofert od implementacji kont. Wspólny kontrakt nie wykonuje pętli po rynkach i nie zwraca zbiorczych wyników.
- E-mail trafia do `externalUsername`, a hasło do `encryptedPassword`, szyfrowane z kontekstem `marketplace:<integrationId>:encryptedPassword`.
- Sprawdzanie dostępu wykonuje `POST <baseUrl>product_offer/count` przez HTTP Basic, zawsze pod adresem API zapisanym na integracji. Wymagane są poprawny rynek, uprawnienia API i dozwolone IP serwera. Odpowiedź musi zawierać `isError: false`.
- Nazwa konfiguracji zawiera rynek i e-mail, a `externalAccountId` pozostaje `null`, ponieważ API nie udostępnia profilu sprzedawcy.
- Formularz ma trzy przyciski z flagami i nazwami krajów, adres API, e-mail i hasło. Szczegóły wyświetlają rynek z tą samą flagą i nazwą. Sprawdzanie połączenia i usuwanie korzystają ze wspólnych metod.
- Każdy rekord reprezentuje konto na jednym wybranym rynku. Powiązania ofert dotyczą tego rekordu; nie tworzymy osobnych serwisów krajowych.

## Adresy API integracji

Każdy formularz marketplace wymaga adresu API. Adres jest walidowany po obu stronach i zapisywany w istniejącym polu `MarketplaceIntegration.baseUrl`. Wymagamy HTTPS bez danych logowania, query i fragmentu; backend normalizuje końcowy ukośnik, aby zachować podaną ścieżkę przy budowaniu adresów zasobów. PrestaShop nadal akceptuje również adres sklepu i dopisuje `/api/`.

Adresy marketplace nie są przechowywane w `.env` ani wybierane automatycznie według rynku. Ponowne sprawdzenie połączenia korzysta z adresu zapisanego na danym koncie. Istniejące konta ERLI/eMAG bez adresu API należy usunąć i dodać ponownie przez formularz — zgodnie z ustaleniem nie migrujemy ich automatycznie. Konfiguracja infrastruktury serwera i źródła MySQL Bolmy pozostaje niezależna.

## Wspólna walidacja duplikatów

Przed zapisem `MarketplaceAccountsService.createIntegration` wywołuje `MarketplaceAccountsRepository.findExisting`. Sprawdzamy kanał, środowisko, rynek i adres API. Dla kont ze zdalnym ID sprawdzamy dodatkowo to ID, a przy jego braku nazwę użytkownika bez rozróżniania wielkości liter (eMAG). Usunięte wpisy są pomijane. Duplikat zwraca HTTP 409 dla każdego dostawcy. To zwykła walidacja w aplikacji, zgodna z pozostałymi modułami; nie dodajemy specjalnych blokad SQL ani migracji.

## Sprawdzanie połączenia i odświeżanie danych

`POST /marketplace-integrations/:id/check-status` wymaga `INTEGRATION:UPDATE`. Serwis pobiera aktywny rekord z wewnętrzną projekcją sekretów, wybiera adapter i odszyfrowuje klucz lub hasło z kontekstem konkretnego konta. Sekret nie trafia do odpowiedzi ani audytu.

Adapter ERLI realizuje `checkConnection` przez ten sam `GET /me` co przy dodawaniu konta. Środowisko `SANDBOX` jest jawnie odrzucane, zamiast kierowania jego tokenu na produkcyjny endpoint. Sukces odświeża nazwę, identyfikator i ustawienia konta, zapisuje `CONNECTED` oraz `lastConnectionCheckAt` i czyści diagnostykę wcześniejszego błędu. Nie zmienia `isEnabled`.

Nieudane sprawdzenie zapisuje `ERROR`, czas sprawdzenia i bezpieczny komunikat błędu w `lastErrorMessage` oraz `lastErrorAt`. Zachowuje wcześniejsze dane sklepu. Zakończona próba zwraca HTTP `200` z `{ integration, error }`; `error` jest `null` przy sukcesie. Błędy samego żądania, brak rekordu i nieobsługiwany kanał zwracają odpowiednie błędy HTTP. Zapis wyniku zawsze wymaga `deletedAt: null`, więc sprawdzenie nie przywróci konta usuniętego w trakcie żądania.

Przycisk „Sprawdź połączenie i odśwież dane” jest dostępny w szczegółach kont Allegro, ERLI, PrestaShop i eMAG dla użytkownika z uprawnieniem aktualizacji. Wynik aktualizuje otwarty modal i pamięć zapytania listy integracji. Błąd połączenia pokazuje komunikat i zapisany status błędu. Bolma ma osobny mechanizm diagnostyczny i nie korzysta z tego endpointu.

## Usuwanie integracji

`DELETE /marketplace-integrations/:id` wymaga `INTEGRATION:DELETE`. Usuwanie jest wspólną operacją serwisu i repozytorium, bez udziału adapterów oraz bez zapytań do marketplace. Bolma pochodzi z konfiguracji środowiska i nie podlega temu endpointowi.

Jedna transakcja ustawia `deletedAt` na integracji, powiązanych `ProductExternalListing` oraz `ProductExternalListingFitment`. Oferty nie blokują usunięcia; usuwamy je razem z integracją. Same produkty i ich `ProductFitment` pozostają. Integracja zostaje wyłączona, wszystkie pola tokenów, klucza API i hasła są czyszczone. Audyt zapisuje wyłącznie bezpieczną projekcję konta.

Frontend korzysta ze wspólnego `MarketplaceAccountDeleteDialog` i po sukcesie unieważnia zapytania integracji oraz produktów, aby usunięte oferty zniknęły także z widoków produktów. Nie dodajemy migracji danych dla przypisania uprawnienia; obowiązuje istniejący mechanizm zarządzania rolami.

## Szyfrowanie sekretów

Wspólny moduł `src/shared/utils/secretEncryption.ts` udostępnia `encryptSecret(value, context)` i `decryptSecret(value, context)`. Korzysta z [AES-256-GCM w node:crypto](https://nodejs.org/api/crypto.html), losowego 12-bajtowego nonce i 16-bajtowego tagu. Zapis ma format `v1:keyId:nonceHex:tagHex:ciphertextHex`; `keyId` jest identyfikatorem wyprowadzonym z klucza, nie jego wartością.

Klucz `INTEGRATION_ENCRYPTION_KEY` w środowisku backendu musi mieć 64 znaki szesnastkowe (32 losowe bajty). Generuj go raz, zachowaj poza Git i zabezpiecz jego kopię. API oraz worker korzystające z tych samych sekretów muszą otrzymać ten sam klucz. Nie używaj `SESSION_SECRET` ani zmiennych `VITE_*` do szyfrowania integracji. `.env.example` zawiera polecenie generowania, bez rzeczywistego klucza.

Dla ERLI kontekstem jest `marketplace:<integrationId>:encryptedApiKey`. Odszyfrowanie wymaga dokładnie tego samego kontekstu; chroni to przed podmianą szyfrogramów między rekordami i polami.

Aktualnie obsługiwany jest jeden klucz. Nie wymieniaj go po zapisaniu sekretów bez procedury odszyfrowania starym i ponownego zaszyfrowania nowym kluczem albo wdrożenia obsługi wielu kluczy. Utrata klucza wymaga ponownego wprowadzenia tokenów. Nie umieszczaj sekretów w logach, URL-ach, audycie ani zadaniach BullMQ.
