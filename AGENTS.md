## Zasady Projektu

- Pisz prosto i czytelnie. Nie dodawaj warstw, helperów, mapperów ani abstrakcji bez realnej potrzeby.
- Trzymaj istniejącą infrastrukturę. Legacy upraszczaj, nie przenoś bałaganu 1:1 i nie dodawaj pomostów bez zgody.
- Moduły pisz przepływem: `routes -> controller -> schemas -> service -> (ew. wcześnie adpaters jeszcze) -> repository -> prisma`.
- `routes`: tylko endpointy i middleware. `controller`: Zod dla `params/query/body`, `req/res`, `try/catch next(error)`. `service`: logika biznesowa i ręczne `AppError`. `repository`: Prisma, include/select, transakcje. `mapper`: tylko DB/odpowiedz zewnetrzna -> response.
- Jeśli moduł ma tylko jeden controller/service, trzymaj `module.routes.ts`, `module.controller.ts`, `module.service.ts` na wierzchu modułu. Foldery `/controllers` i `/services` rób dopiero przy kilku plikach.
- Typy requestów i response’ów rozdzielaj w `/types`, np. `module.request.types.ts` i `module.response.types.ts`.
- Typy requestów wynikające ze schem Zoda deklaruj przez `z.infer<typeof schema>`, nie przepisuj ręcznie pól ze schemy. Ręczne typy zostaw tylko dla danych, które nie pochodzą bezpośrednio z walidowanego inputu, np. upload adapter albo dane repozytorium.
- Kontrakt API: create/update/get zwracają obiekt, getAll listę obiektów, delete `{ message: string }`. Nie opakowuj pojedynczego zasobu w `{ item }`.
- Nie twórz pustych wrapperów i funkcji, które tylko zmieniają nazwę istniejącej funkcji. Helper ma mieć realną logikę albo usuń go.
- Backend nie buduje fallbacków pod UI typu `"Brak"`; brak wartości to `null`.
- Nie twórz snapshotowych endpointów, jeśli domenowo istnieją akcje typu add, patch, delete, install.
- Nie dodawaj barrel files `index.ts`, jeśli import z konkretnego pliku jest czytelny.
- Guardy w routes deklaruj jawnie na górze pliku po importach lub w osobnych plikach access, np. `const canReadProducts = requireModule([{ module: modules.products, level: accessLevels.read }]);`.
- Upload: Multer konfiguruj w `config/multer.ts` i modułowym `/uploads`. `routes` odpala Multera, `controller` robi cleanup świeżo zapisanych plików w `catch`, a `service` nie przyjmuje `Express.Multer.File`. Globalne typy/helpery uploadu trzymaj globalnie, modułowe `/uploads` tylko dla konfiguracji i logiki specyficznej dla pól danego modułu.
- Nie uruchamiaj aplikacji ani testów, chyba że użytkownik o to poprosi.
- Przy większych zmianach sprawdzaj martwy kod, zbędne importy i pozostałości po starej implementacji; pewny dead code usuwaj.
- Jeśli decyzja jest architektonicznie szkodliwa, zatrzymaj się i powiedz przed implementacją.
