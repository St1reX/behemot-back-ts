# Importy

Moduł `imports` zastępuje `bolma` oraz importery produktów CLI. Obecnie obsługuje wyłącznie Bolmę: najpierw synchronizuje katalog pojazdów, następnie importuje produkty. Zastępuje także skrypt CLI `seedVehicles.ts` i polecenie `db-seed:vehicles`. Importer BaseLinkera i wspólny seeder produktów zostały usunięte.

`imports.routes.ts` → `imports.controller.ts` → `imports.service.ts` → `repositories/bolmaImportRepository.ts`.
Walidacja i mapowanie danych Bolmy są razem w `mapper/bolmaProduct.mapper.ts`, a trwały dziennik i raport XLSX w `report/bolmaImport.report.ts`. Katalog raportów, nazewnictwo i wyszukiwanie najnowszego pliku są w `uploads/imports.upload.ts`, z użyciem wspólnego `getUploadDirectory`. Kontroler odpowiada za wysłanie pliku przez `res.download`. Synchronizacja pojazdów jest w `repositories/bolmaVehicleRepository.ts`, a jej arkusze w `report/bolmaVehicle.report.ts`. Konfiguracja MySQL pozostaje w `config/database.ts`. Moduł nie implementuje adaptera marketplace.

## API i uprawnienia

- `GET /imports/bolma/configuration` — bezpieczny odczyt konfiguracji, `INTEGRATION:READ`.
- `GET /imports/bolma/status` — sprawdzenie połączenia MySQL dla zalogowanego użytkownika; korzysta z niego także kafelek pulpitu.
- `POST /imports/bolma/products` — `{ confirmed: true }`; synchroniczny import zakończony odpowiedzią XLSX. Wymaga łącznie `INTEGRATION:READ`, `INTEGRATION:UPDATE`, `PRODUCT:CREATE`, `PRODUCT:UPDATE`, `CAR_BRAND:CREATE`, `CAR_MODEL:CREATE`, `CAR_GENERATION:CREATE`.
- `GET /imports/bolma/products/report/latest` — pobranie najnowszego gotowego raportu ze wspólnego katalogu Bolmy, `INTEGRATION:READ`. Wybór według daty modyfikacji pliku XLSX. Brak plików daje 404.

Nie ma kolejki ani automatycznych ponowień. Blokada Redis z odnawianą dzierżawą zapobiega równoległym przebiegom, również między instancjami API. Utrata blokady przerywa import przed kolejnym rekordem. Każde potwierdzenie rozpoczyna nowy przebieg; identyfikator i nazwę pliku generuje backend. Frontend nie przechowuje identyfikatorów raportów ani historii w localStorage.

## Katalog pojazdów

Przycisk „Synchronizuj” uruchamia oba etapy pod wspólną blokadą Redis. Najpierw importer sprawdza odczyt produktów źródłowych i waliduje stały katalog, potem synchronizuje marki, modele i generacje w jednej transakcji `Serializable` z limitem 120 sekund. Dopiero po jej zatwierdzeniu odczytuje aktualne słowniki i zapisuje produkty. Błąd synchronizacji pojazdów wycofuje cały etap wraz z audytem i zatrzymuje import produktów. Utrata połączenia lub blokady jest sprawdzana także podczas synchronizacji pojazdów, przed zatwierdzeniem transakcji. Błąd późniejszego produktu nie cofa zatwierdzonego katalogu.

Źródłem pojazdów jest stały snapshot list Bolmy dostarczonych 24.11.2026 w `shared/constants/vehicleCatalog.constants.ts`, a walidację i normalizację zapewnia `shared/utils/vehicleCatalog.ts`. Nie pobieramy marek ani modeli z MySQL i nie parsujemy tytułów przy uruchomieniu. Aktualizacja katalogu wymaga zmiany danych stałych. Przed zapisem sprawdzane są długości nazw, zakresy lat, duplikaty pełnych wpisów i kompletność przypisania źródeł.

Dopisywane są tylko brakujące aktywne marki, modele i dokładne zakresy generacji po normalizacji nazw. Istniejące dane nie są usuwane, przemianowywane ani scalane; usunięte logicznie wpisy pozostają bez zmian. Niejednoznaczne istniejące marki, modele lub generacje przerywają transakcję. Nowe wpisy otrzymują audyt bieżącego użytkownika w tej samej transakcji.

Warianty silnika, nadwozia i wyposażenia pozostają w nazwach modeli. Tylko identyczna marka, pełny model i dokładny zakres lat są jednym wpisem; nakładające się zakresy pozostają osobnymi generacjami. Model bez początku produkcji nie tworzy generacji. Koniec `null` przy podanym początku oznacza brak końca w źródle. Wpis z modelem `null` tworzy wyłącznie markę. Oryginalne identyfikatory `id_kat`, tytuły i uwagi są zachowane w raporcie i służą do mapowania dopasowań produktów.

## Zasady zapisu produktów

Źródłem są `products` o `status = 1` i parametry `products_2_params` o ID 1, 2, 4. SKU jest przycinane; dla powtórzeń wygrywa rekord o najwyższym numerycznym ID. Starsze rekordy i brak SKU są pomijane.

Nowe produkty mają `isLegacy = true` i importowaną wersję treści. Mapowane są nazwa, długość w cm, waga w kg, lokalizacja, dział i dopasowania do istniejącego katalogu pojazdów. Parametr długości całkowitej ma pierwszeństwo. Nieznany dział/kategoria daje ostrzeżenie; niejednoznaczny słownik lub niepoprawne dane dają błąd rekordu.

Istniejące aktywne legacy o importowanej wersji treści mogą otrzymać wyłącznie pustą nazwę oraz brakującą lub niepoprawną (<= 0) długość/wagę. Produkty zarządzane przez aplikację, usunięte i niejednoznaczne SKU pozostają bez zmian. Import nie usuwa rekordów, nie zmienia źródła, nie pobiera cen, stanów, zdjęć ani ofert.

Produkt, dopasowania i audyt bieżącego użytkownika zapisują się w jednej transakcji `Serializable`. Cały import nie jest jedną transakcją. Błąd rekordu nie blokuje pozostałych, a przerwanie nie cofa wcześniejszych zapisów. Nie należy równocześnie zmieniać SKU ani słowników w panelu.

## Raport i przerwania

Jeden XLSX zawiera arkusze produktów: INFO (utworzone, uzupełnione i istniejące produkty), WARNING (pominięcia, konflikty i uwagi do danych), ERROR (błędy rekordów i przerwanie przebiegu). Arkusze zawierają podsumowanie, identyfikatory, SKU, parametry i zmiany przed/po, mają filtry, zamrożone nagłówki i kolorystykę poziomów. Ostrzeżenie może dotyczyć produktu zapisanego poprawnie. Dodatkowe arkusze `Katalog pojazdów`, `Marki`, `Modele`, `Generacje` i `Źródła pojazdów` zawierają wynik etapu, liczbę utworzonych i istniejących wpisów, ich identyfikatory, pełne mapowanie kategorii źródłowych i uwagi. Jeżeli etap pojazdów nie został zatwierdzony lub nie zapisano jego wyniku w dzienniku, podsumowanie wskazuje to jawnie, a szczegóły błędu są w ERROR. Liczniki INFO/WARNING/ERROR dotyczą wyłącznie produktów.

Raport oraz dziennik JSONL są zapisywane w `UPLOADS_ROOT_PATH/imports/bolma/`. Dziennik jest opróżniany na dysk po każdym rekordzie produktu oraz po zatwierdzeniu całego etapu pojazdów. Wyniki pojazdów i mapowania zapisujemy w dzienniku przed rozpoczęciem zapisu produktów. Gotowy XLSX trafia na docelową ścieżkę dopiero po zamknięciu całego pliku. Nie jest publicznym uploadem. Aplikacja nie usuwa żadnych raportów ani dzienników. Starsze pliki są dostępne administracyjnie przez FTP; panel udostępnia tylko najnowszy gotowy XLSX. Dzienniki JSONL, pliki .part i podkatalogi nie biorą udziału w wyborze najnowszego raportu. Należy uwzględnić pliki w polityce miejsca i kopii zapasowych. Instancje API muszą współdzielić ten katalog przy pracy na wielu serwerach.

Modal blokuje zamknięcie i nawigację podczas żądania. Frontend i odpowiedź serwera nie mają limitu czasu importu; reverse proxy/load balancer musi dopuszczać odpowiednio długie żądania. Utrata połączenia przerywa przetwarzanie przed kolejnym rekordem i finalizuje raport dotychczasowych zapisów. Przycisk w modalu pobiera najnowszy gotowy raport Bolmy niezależnie od przeglądarki i autora importu. Podczas trwającego importu może to być raport poprzedniego przebiegu. Przy twardym zatrzymaniu procesu dziennik może pozostać bez podsumowania i bez XLSX; wymaga wtedy sprawdzenia administracyjnego. Nie należy w takiej sytuacji zakładać, że nie dokonano zapisów.

Frontend korzysta z `api/files/download.ts`, tak jak wzorzec Mondaya: `ImportsApiClient` zwraca `DownloadedFile` (blob i nazwę z Content-Disposition), a komponent wywołuje `saveDownloadedFile`. Klient API nie wykonuje operacji na DOM.
