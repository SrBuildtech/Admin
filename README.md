# SR Build Tech Business Portal

The public brochure site lives at the domain root. See the [public website guide](site/README.md) for local development, content updates, and media replacement.

The portal supports Google and invited email/password authentication, access management, inventory, purchase receiving, and sales invoicing. React and Vite render the portal. Supabase Auth establishes identity. PostgreSQL owns membership, permission checks, invitation acceptance and audit history.

Use the **Workspace** side drawer to browse the pages available to your role. Select a group such as **Finance** to see its pages. On desktop, use the drawer button to expand or collapse it. On mobile, open it from the top bar. Use **Search** or Ctrl/Cmd+K to find pages and records by name.

## Portal design system

Use the shared tokens and patterns in [portal-design.css](src/portal-design.css) for admin screens. The dashboard defines the light and dark palettes, Geist interface type, Geist Mono metrics, and shared headings, cards, fields, and tables.

Use 8 px for related items, 16 px for card padding and grouped controls, and 24 px between sections. Use the 4 px half-step for spacing inside compact controls. The shared toolbar controls and base table rows use a 36 px height, button labels start at 12 px, and table actions use underlined text with regular-weight cells and headers.

## Local setup

1. Apply the SQL files in `supabase/migrations/` in filename order using the Supabase SQL Editor, or use `supabase db push` from a linked Supabase CLI checkout. An existing Phase 1 database only needs the trade migration.
2. In Google Cloud, configure the OAuth consent screen and a Web application OAuth client. Add the callback shown in Supabase under **Authentication → Sign In / Providers → Google** to the client’s authorized redirect URIs. Enable Google in Supabase and enter the OAuth client ID and secret there. If the Google consent app is in testing mode, add the owner and test invitees as test users.
3. In Supabase **Authentication → URL Configuration**, add the frontend URLs you will use, including `http://localhost:5173/` for development. Set the production URL as the Site URL before deploying.
4. Copy `.env.example` to `.env.local` and fill in the Supabase project URL and publishable key. The frontend uses these values at build time. Keep OAuth secrets, database credentials, and any Supabase service-role key out of the frontend.
5. Run `npm ci`, then `npm run dev`.

## Bootstrap the Super Admin

1. Have the business owner open the portal and sign in with their verified Google account. The portal shows an access gate while the account awaits setup.
2. In the Supabase SQL Editor, run the following as the database administrator, replacing the example with the owner’s verified Google email.

   ```sql
   select erp_access.bootstrap_owner('owner@example.com');
   ```

3. Reload the portal as the owner. The setup function is restricted to database administrators and succeeds only once. The portal protects the owner from suspension, reassignment or invitation. Keep the Google account recovery and second-factor settings current.

## Invite and manage staff

Create a role in **Roles**, or choose a built-in role from **Members → Add member**. Enter the member’s email address and set optional individual overrides. An explicit deny takes precedence over the role and any grant. Choose the built-in **Admin** role and grant the desired actions to create an additional administrator.

The portal sends the invitation email with the role, duties, invitation link, and instructions for setting up a PIN. If delivery fails, retry or copy the invitation link. Share production invitations from the production domain. An invitation expires after three days and can be redeemed once by the matching verified email address. Revoke an old link before issuing a replacement. A suspended membership loses server-side access immediately. Re-enable the existing membership to restore it.

The three administration permissions control user management, role management, and management of administrators. Delegated admins can grant only permissions they hold. The Super Admin can edit custom roles already assigned to members or pending invitations. The audit view requires its own permission and shows up to 100 recent access events.

### Automatic invitation email

Set `RESEND_API_KEY` and `INVITATION_FROM` in the Vercel production environment using a sender from a verified Resend domain. The existing Supabase URL and publishable key are used to check permission before sending. `PORTAL_URL` is optional and defaults to the production portal. Deploy the invitation migration first. Expired invitations disappear from the pending directory and cannot be redeemed. The database keeps their history for audit.

### Staff password setup and recovery

1. In Supabase **Authentication → Sign In / Providers**, enable **Email**, **Allow new users to sign up**, and **Confirm email**. Use the exact portal URL in **URL Configuration**.
2. Configure custom SMTP for Auth emails so staff outside the Supabase project team can receive verification codes. For Resend, use a verified sender, SMTP host `smtp.resend.com`, port `587`, username `resend`, and the Resend API key as the SMTP password. The portal’s existing Resend invitation settings send the invitation email separately.
3. In **Authentication → Email Templates**, include `{{ .Token }}` in **Confirm signup**, **Magic link**, **Reset password**, and **Reauthentication**. Label it as the code to enter in the portal. Enable **Secure password change** for verification when changing passwords from an older session.
4. Apply `20261205000100_invited_passwords_and_four_digit_pin.sql` in the Supabase SQL Editor. This turns on staff email/password sign-in and four-digit PINs. Existing Google accounts can set a password from **Profile and security** and retain their existing memberships. Google sign-in remains available.

For a new member, the invitation opens the email verification screen. After verifying the inbox, the member sets a password and is prompted to create a PIN. Supabase can issue an Auth account separately from the portal, but the portal only grants access to an active membership and redeems invitations against the matching verified email. The main login shows **Continue with Google**. Members who use a portal password can open [email sign-in](https://srbuildtech.com/admin?sign-in=email). To recover a password from that page, use **Forgot password?**, verify the emailed code, and set a new password.

### Workspace adjustments

Refresh in the header reloads the current module. A browser refresh restores the last permitted module in that tab. State dropdowns show names alphabetically. Dropdowns with over 12 choices have a search field. Excel exports include a separate **Export details** sheet with the firm, GSTIN, signed-in account, date and time in IST, and data description. Import templates keep their headings in row 1.

Choose the invoice GST type based on the supplier state and place of supply. In-state invoices use CGST plus SGST or UTGST. Interstate invoices use IGST. Enter the combined line and charge rates for split GST. Whole-rupee rounding is optional and posts the difference separately from GST. Vendor records can include a contact person, email, and a list of existing SKUs.

## Browser PIN lock

Open **Profile and security** while signed in and choose a four-digit PIN. The PIN protects the current signed-in browser session. Reopening or refreshing a tab asks for the PIN and verifies it as soon as the fourth digit is entered. Use the lock button beside your profile to lock open portal tabs. Five wrong attempts cause a 15-minute cooldown. An existing six-digit PIN is still required for its original session until the member unlocks and changes it, or signs in again and sets a new PIN.

The database checks the unlocked tab on protected API calls. Each tab has a random unlock token held in memory. The database stores a bcrypt hash of the PIN and fingerprints of unlocked tabs. Role permissions and membership are checked as usual after unlocking.

## Verification and deployment

Run `npm test` to apply the migration to an isolated PostgreSQL runtime with Supabase Auth fixtures and exercise access RPCs using anonymous and authenticated database roles. Run `npm run build` to type-check and build the frontend.

For a real-provider smoke test, sign in as the owner and invite a test email address. Try the wrong email first, then verify the intended inbox, set a password, and create a PIN. Check that the invitation cannot be reused, the new password works after signing out, and password recovery delivers the code. Suspend the test member and confirm an existing session cannot read protected data.

Deploy the Vite `dist/` directory to a static HTTPS host with the correct Supabase build environment, and add the exact production redirect URL to Supabase. Use each subsequent module’s action keys in server-side checks and PostgreSQL RLS policies via `public.erp_has_permission(text)`. Use separate protected queries or views for sensitive cost and profit fields.

## Phase 2 operations

- Add categories, products, customers, and vendors. Product records define a stock unit, fractional precision, selling rate, GST rate and discount ceiling. Products begin at zero. To migrate existing stock, record its quantity and per-unit cost from the product’s **History** before the first movement.
- Create a purchase order in **Purchases**, then open it and choose **Receive goods**. Record partial receipts against outstanding lines. Order creation leaves stock unchanged. Receiving records the movement and updates weighted-average stock cost.
- Create an invoice in **Sales & invoices**, select a customer and products, choose the supplier state and place of supply, and enter any discount and additional charges. Review the GST line above the grand total before posting. Posting assigns an invoice number, saves the billing and rate snapshots, and writes the stock deductions in one transaction. Use **Print invoice** from the posted record if your role permits it.

Amounts are in INR. Rates are tax-exclusive. Discounts reduce the taxable value before GST. The invoice calculates rounded per-line GST and GST on explicitly rated additional charges. Same-state transactions split the tax into CGST and SGST or UTGST. Inter-state transactions use IGST. The database recalculates all amounts and checks available stock at posting. Supply state, GST rates, and cost inputs must reflect the actual transaction.

Inventory uses a company-wide weighted-average cost per product and tracks quantities by warehouse. Purchase freight and loading are apportioned by pre-tax line value (by quantity for a zero-value order). Purchase GST is tracked separately from inventory cost, assuming the tax is recoverable. The schema preserves the cost per unit on each posted invoice line for later profit reporting. Roles need the relevant purchase-price permission to read purchase costs. Sensitive cost snapshots are excluded from invoice reads.

The current invoice supports the stock and GST workflow. See Phase 8 for supplier tax invoice setup and document requirements. Customer returns and credit notes are described in Phase 9.

### Trade verification

Run `npm test` and `npm run build`. Trade tests cover partial receipts, weighted costing, stock history, atomic rollback, duplicate request protection, sales discounts, GST modes, write permissions, and purchase-cost visibility. Before deployment, run the order-to-receipt and invoice-to-stock flows as the owner and a restricted employee on the target Supabase environment.

## Phase 3 payments and financial reports

From **Payments & accounts**, select a posted invoice or a fully received purchase and record a payment. Payment amounts are capped at the document balance. Record separate entries for each payment method when a customer splits a payment. Record expenses from **Expenses**. To correct a posting, use **Reverse** and enter a reason. The original and its offset remain in the ledger.

The reports use Indian Standard Time. Sales revenue excludes GST and includes additional charges. Cost of goods sold comes from the weighted-cost snapshots on posted invoice lines. Gross profit is net sales less that cost. Operating result also subtracts recorded expenses. The operational report recognizes expenses on their booking dates. Net cash and non-cash movement cover posted activity within the selected dates. They do not represent reconciled bank or cash balances. Vendor balances begin after final receipt and do not track supplier advances.

Access to financial reports requires **Reports → View**. Cost and profit figures additionally require **Reports → View profit**. Payment posting and reversal require **Payments & accounts → Manage payments**. Expense posting and reversal use **Expenses → Create** and **Expenses → Archive**.

## Vercel deployment from GitHub

Set the Vercel project root to the root of the GitHub repository and its production branch to `main`. The tracked `vercel.json` sets the Vite build and output directory. Commit source, migrations, the lockfile, and tests. Local credentials, dependencies, and generated build files are excluded by Git.

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in the Vercel project's production environment before building. Use the project's browser-safe Supabase key. Add the Vercel production URL to Supabase's allowed auth redirects. Deployments from GitHub build the frontend. They do not apply the SQL migrations. Apply any pending files from `supabase/migrations/` in order in the target Supabase project, then verify the owner can sign in and open each new module.

### Custom domain

The portal is served at `https://srbuildtech.com/admin`. Vercel temporarily redirects requests for the custom domain root to `/admin`. Remove that redirect when the public site is ready. Keep the portal's `/admin` route and `/admin/assets/` available if the public site and portal are later served from separate projects. The existing Vercel URL continues to serve the portal.

Allow the exact `https://srbuildtech.com/admin` return URL in Supabase Authentication → URL Configuration and set it as the Site URL after cutover. Google Cloud's OAuth redirect URI stays set to the Supabase Auth callback. If you add the custom domain to the Google client's JavaScript origins, use `https://srbuildtech.com`.

## Phase 4 sales and purchasing workflows

- **CRM & follow-ups** records customer notes, pipeline stage, due date, lead source, expected value, and an assigned employee. The agenda highlights due and overdue work in the portal. Staff can see follow-ups they created or were assigned. Team-wide viewing and assigning other staff require **Customers → Approve**. Use **Customers → Create** and **Customers → Edit** to add or update follow-ups.
- **Quotations** uses the same product rates, discounts, and GST calculations as invoices. Mark the quote sent and then accepted with **Sales & invoices → Edit**. **Sales & invoices → Create** lets staff convert an accepted current quote. Quotes do not reserve stock. Conversion rechecks available stock, GST, and pricing before posting the invoice and deducting stock. Reissue the quote if the pricing or GST rate changed.
- **Reorders** shows live low-stock suggestions and accepts manual requests. Approve the request and create a linked purchase order. Receive stock in **Purchases** so the reorder reflects actual partial and final receipts. Creating a request, approving it, and placing the purchase use separate permissions.
- **Vendor rates** compares the latest recorded quote and per-unit freight with the last received purchase rate and landed cost. The comparison requires **Vendors → View** and **Vendors → View purchase prices**. Recording vendor quotes also requires **Vendors → Edit**.

Follow-up reminders are in-app. Reorder Excel and PDF exports are described in Phase 6. Apply the operations migration to the target Supabase project before enabling these workflows there.

## Phase 5 staff, delivery, and warehouses

- **HR & staff** keeps the employee directory, attendance, leave decisions, and salary or advance records. Creating or deactivating staff does not change portal access. Link an existing account with a matching email from the employee detail view. Invites and access suspension are still handled in Members. Payroll history requires **HR & staff → Manage payments**. Salary records are separate from financial expenses and cash movement. For linked employees, sales, collections, and audit activity follow the viewer's existing module permissions.
- **Delivery** schedules a quantity against an invoice item and tracks preparing, dispatch, partial receipt, and completion. An invoice item can be split across deliveries. Progress uses cumulative delivered quantity and a proof reference. Delivery activity does not change invoice totals or deduct stock again.
- **Warehouses** assigns pre-existing balances and stock history to Main Shop during migration. Add locations and transfer stock between them. Invoice posting, accepted quote conversion, opening stock, and purchase receipts can select a location. Company-wide weighted-average cost is retained. Warehouse valuation requires **Inventory → View purchase prices**.

Apply the fulfilment migration to production Supabase. Government-ID and photo uploads, proof attachments, and payroll-to-ledger automation are outside this phase. Signed receipt references can be stored as proof of delivery.

## Phase 6 dashboard and data exchange

- **Dashboard** shows sales, stock metrics, and profit figures according to the viewer’s permissions. Set the date range to review daily or monthly invoiced sales. Current alerts show low and sold-out stock, open reorders, pending receipts, follow-ups, scheduled deliveries, and payment due dates. Alerts refresh in the portal. Set a document’s due date from **Payments & accounts** to include it in payment reminders.
- **Import & export → Import records** and module-level **Import Excel** shortcuts accept .xlsx templates for products, categories, customers, vendors, opening stock, staff, historical purchases, and opening customer or vendor balances. Use row 1 for the headings, keep codes and phone numbers as text, and upload up to 200 data rows per workbook. The workbook import migration enables HSN/SAC and optional opening quantity, unit cost, and warehouse on the same product row. Import categories first when products reference them by name. Opening stock can also be imported separately by SKU. Review the matched headings, row values, and validation results before confirming. Use **View records** after the import to open the relevant module. You can create new rows, skip duplicates, or explicitly update matching records where supported. Updates match products by SKU, staff by code, and contacts by exact case-insensitive name. If records changed since preview, confirm the refreshed preview before saving. A failed batch leaves all records unchanged.
- **Import & export → Export records** downloads .xlsx or CSV for the enabled data set, with search and date filtering where applicable. Reports use the chosen range or the current month. The export checks the module’s view and export permissions along with **Excel tools → View** and **Excel tools → Export**. Purchase pricing and profit figures retain their normal permissions. Larger exports require a narrower search after 5,000 source rows. **Reorders** also has Excel and PDF downloads for the current search. PDFs require **Reorders → Print**.
- **Import & export → Compare workbooks** runs an exact-match VLOOKUP across key columns or HLOOKUP across key rows. Select two sheets in one workbook or load a second workbook, then choose the key and comparison fields for both. The comparison runs in the browser and flags duplicates, missing keys, and changes. Use **Record code** to match the same record across exports of a data set. Each Excel export also has a separate **Workbook ID** in **Export details**. Use a shared key such as SKU for older or external files, and format codes with leading zeros as text.
- Apply the insights migration to production Supabase before rollout. Historical purchases and opening balances use the accounting cutover workflow below. Opening stock imports post to the default warehouse and can only be entered before the first stock movement.

All import validation runs against the same database rules used by manual records. The workbook parser, spreadsheet writer, and PDF generator load on demand.

## Phase 7 accounting cutover

Apply the cutover migration after the insights migration. In **Import & export**, download the matching workbook template. Import the referenced customers, vendors, and products first.

- **Historical purchase lines** records one row per vendor invoice reference and SKU. Use the actual invoice date. Enter GST and freight or loading as amounts allocated to each line. Imported history appears in **Purchases → Historical purchases** and can be exported by date. It does not receive stock, change valuation, or create a vendor payable.
- **Opening customer balances** and **Opening vendor balances** record the unpaid amount per legacy invoice or bill on the cutover date. Use a unique legacy reference per contact and an optional original due date. Opening balances appear in **Payments & accounts** and can be settled or have payments reversed using the standard ledger. The opening amounts themselves do not post cash, revenue, or expenses.
- Import stock using **Opening stock** for quantities physically on hand at cutover. If an archived purchase remains unpaid, import its outstanding amount separately as an opening vendor balance. Keep the same reference for reconciliation.
- Use **Create new records only** to surface duplicates or **Skip duplicates** for repeat files. Legacy records use an append-only import. Verify each workbook before confirmation. Imports resolve exact case-insensitive customer and vendor names and reject ambiguous names. References matching a live ERP document for the same party are rejected. A recorded legacy purchase reference can't be reused on a new purchase order for that vendor.

## Phase 8 invoice settings and printing

Apply the invoice profile migration after the cutover migration. Open **Invoice settings** with Settings View and Edit permissions. Save the supplier legal name, registered address, state, GSTIN if registered, and optional contact details, terms, return policy, and default payment term. GSTIN format, checksum, and state prefix are validated locally. Verify your registration and tax treatment before issuing statutory documents.

Set the HSN or SAC code on each applicable product from **Inventory → Edit**. The invoice stores the product code and supplier details at posting, including when an accepted quotation is converted. Existing invoices retain their original records. The date displays in Indian Standard Time. A default term sets a due date on new invoices, which finance staff can change in Payments & accounts.

From a posted invoice, use **Print invoice** to print or save a PDF from your browser, or **Copy invoice** to copy the rendered text. Print requires **Sales & invoices → Print**. Copy requires **Sales & invoices → Export**. Payment figures additionally require Payments View or Manage payments. The print layout includes the amount in words, the applicable GST breakdown, and space for an authorised signature. A configured profile without a GSTIN can post zero-GST invoices. Verify your HSN requirements, pricing, place of supply, and invoice policy for each transaction. IRN and e-invoice filing are outside this implementation.

## Phase 9 customer returns and credit notes

Open a posted invoice and choose **Create return**, or start in **Returns & credits**. Enter the quantities and reason. Select **Restock** only for goods suitable for resale, then choose the receiving warehouse. Finish or cancel open deliveries before returning items from those lines.

The preview uses the original invoice's taxable line amounts and GST components. It allocates rounding across repeat partial returns so the final credit matches the original amounts. Only product lines are credited. Original transport and other invoice charges remain on the invoice. The posted invoice remains intact. Credits reduce receivables and net sales and GST on the credit date. Only restocked items restore inventory value and reverse their original cost of goods sold.

When a credit exceeds the unpaid invoice balance, the preview shows the difference to refund. A user with Manage payments permission records the completed refund method and reference. The portal records the refund in Payment history and subtracts it from customer receipts. Refund posting does not send money through a payment provider. If the preview changes because an invoice payment or another return posted, review again before posting.

Reading a credit note requires Sales View, posting requires Sales Approve, and printing requires Sales Print. Restocking also requires Inventory Edit. Apply the returns migration after the invoice profile migration. Supplier returns are described in Phase 10. Reversals are covered in Phase 11. Crediting invoice-level charges and statutory filing remain outside this workflow.

## Phase 10 supplier returns

Open a fully received purchase and choose **Create supplier return**, or start in **Supplier returns**. Select the quantities to send back, the dispatch warehouse, and the supplier's credit reference. Preview the taxable credit and GST before posting. The portal limits the return to the remaining original received quantity and the available quantity in the selected warehouse. Multiple partial returns reconcile the original line amounts to the paisa.

Supplier returns reduce stock and payables in the same transaction. The credit uses original purchase prices and GST. Freight and loading remain on the purchase. Stock leaves at the current weighted-average cost, and the difference between that cost and the pre-tax supplier credit appears as **Supplier return variance** in financial reports. When the credit exceeds the unpaid balance, record the refund already received from the supplier. Payment history and cash movement reflect the receipt. Supplier return posting records these events in the ERP and does not initiate a payment or file a statutory document.

Reading supplier return notes requires Purchases View. Prices on notes and exports also require **View purchase prices**. Posting additionally requires Purchases Approve and Inventory Edit. Recording a refund requires Manage payments. Use **Print return note** with Purchases Print, or export from **Import & export** with the corresponding data export permissions. Apply the supplier returns migration after customer returns before using this workflow in production.

## Phase 11 return reversals

Open the posted customer credit note or supplier return and choose **Reverse**. Enter a reason. For a stock correction, confirm the physical movement in the original warehouse. Reverse the newest active note for each invoice or purchase first so partial credits retain their original GST rounding. A customer restock reversal requires the goods to be available in the original warehouse. For a supplier return reversal, recover the goods into the original warehouse before posting.

The portal appends an **RR** record, marks the original note reversed, and keeps the audit history. It offsets the credit, stock movement, and any refund on the reversal date. For customer restock reversals, stock leaves at the current weighted-average cost. For supplier reversals, stock is restored at the cost recorded when it left. Amounts already booked in prior reporting periods retain their original dates.

If the original note recorded a refund, enter the method and reference for the actual refund offset. For a customer refund this is money recovered from the customer. For a supplier refund this is money paid back to the supplier. The ERP records these movements without sending or collecting funds. Reversals use the usual approval, inventory, and payment permissions. Apply the return reversals migration after the supplier returns migration before production use.

## Phase 12 cash and bank reconciliation

Open **Cash & bank**. Add an account with the balance immediately before the first day you intend to track. The opening balance is an account starting point and is excluded from sales and expenses. In **Unassigned movements**, link the existing payments, expenses, and refunds to their accounts. Use cash accounts for cash and bank accounts for UPI, card, or bank transfers. A payment and its reversal share an account. Refunds and refund offsets are assigned separately because their actual payment methods can differ.

Use **Record transfer** for completed cash deposits, withdrawals, and transfers between tracked accounts. The transfer debits one and credits the other without affecting sales or expenses. If a transfer is entered in error, use **Reverse transfer** to record the offset. Account balances reflect assigned movements and recorded transfers. Bank feeds and automatic bank or UPI payments are outside this phase.

Open an account and choose **Reconcile account** to compare its balance through a date with a bank statement or a physical cash count. Matching balances close the period. Reopen the most recent closed period with a reason before correcting its movements. Reopening preserves the original reconciliation record. The read permission is Payments View and changes require Manage payments.

Apply the treasury migration after return reversals. Existing payments and refunds stay unassigned until staff link them to their actual accounts.

## Phase 13 customer and vendor statements

Open **Finance → Statements**, select **Customer** or **Vendor**, find the contact by name, phone, or GSTIN, and choose a date range. The statement shows the balance before the period, chronological entries, running balances, and the closing balance. Dates use Indian Standard Time.

Customer debits increase receivables and vendor credits increase payables. Posted invoices and fully received purchases appear alongside imported opening balances, payments, credits, refunds, and reversals. Supplier purchases enter the statement on their final receipt date. Archived purchase lines and internal cash or bank transfers are reference records outside the counterparty balance.

Periods up to one year are available. The on-screen ledger paginates at 25 lines and preserves the running balance across pages. Use **Excel**, **CSV**, or **PDF** to download the complete selected period, up to 5,000 transactions. Viewing requires Payments View, Excel and CSV require Payments Export, and PDF requires Payments Print. Apply the party statements migration after treasury to enable the new view.

## Phase 14 stock counts and adjustments

Open **Stock adjustments → Record count**. Select a product and warehouse, enter the physical quantity on hand, and explain the difference. The counted quantity is the new warehouse balance. Choose Count correction for gains or shortages, Damaged stock for damaged goods taken out of available stock, or Stock loss for missing goods. If warehouse stock changes while you count, refresh and verify the physical count before posting.

Posting updates warehouse stock, company-wide stock, and the movement history in one transaction. The adjustment uses the existing weighted-average unit cost. Its value appears in the operating result for users with profit access. A product with no recorded cost has a zero-value adjustment. The dashboard flags negative adjustments recorded today. Use another physical count to correct an earlier count so both entries remain in history.

Viewing requires Inventory View. Posting also requires Inventory Edit and Inventory Approve. Adjustment history shows valuation only to users with Inventory View purchase prices. Apply the stock counts migration after the party statements migration.

## Phase 15 product and category profitability

Open **Finance → Product profitability** and choose product or current category, a date range, and an optional search. The report uses posted invoice line amounts after discounts and before GST. It includes customer returns and reversals on their posting dates. It uses the cost captured on the original invoice. A return reverses that cost only when stock was restored.

With no search filter, the reconciliation shows invoice-level charges and any difference between the original sale cost attributed to the product and the actual cost recorded when reversing a customer return. These amounts reconcile product gross profit to the company gross profit in Financial reports. Operating expenses, supplier return variance, and stock adjustments remain in the operating result. Historical sales group under the product's current category.

Viewing requires Reports View and View profit. Excel and CSV require Reports Export. Apply the profitability migration after stock counts.

## Phase 16 receivables and payables aging

Open **Finance → Aging reports** and choose Receivables or Payables. Search a contact or document reference to narrow the totals. Select a bucket to filter the document list. The current bucket includes balances due today or later. Overdue buckets cover 1–30, 31–60, 61–90, and 91 or more days past due. Documents with no due date have their own bucket.

This is a live report as of the current date in Indian Standard Time. Open amounts use the same posted payments, credits, refunds, reversals, and opening balances as the receivables and payables ledgers. Fully settled documents are omitted. Vendor purchases appear after final receipt. Assign or correct due dates from **Payments & accounts**.

Viewing requires Payments View. Excel and CSV require Payments Export and use the current search and bucket. Apply the aging migration after profitability.

## Phase 17 warehouse stock movement ledger

Open **Staff & logistics → Stock movement ledger** and select a product, a warehouse or All warehouses, and a date range. The ledger shows opening and closing balances, additions, removals, and the running balance after each posted movement. Dates use Indian Standard Time.

A transfer appears as an outgoing or incoming movement for the selected warehouse. In All warehouses, it appears once with the physical quantity moved and zero change to total stock. Receipts, sales, returns that change stock, return reversals, and stock adjustments are included.

Viewing requires Inventory View. Excel and CSV require Inventory Export. Sales and purchase document references require the respective view permission. Apply the stock ledger migration after aging.

## Phase 18 sales register

Open **Finance → Sales register**. Set the posting-date range in Indian Standard Time and optionally filter by document type, customer name, or reference. The report shows amounts before GST, CGST, SGST, IGST, and totals including GST. Invoice-level charges are included in the amounts before GST. Posted customer credits reduce sales and tax, and their reversals restore those amounts on the reversal date.

Viewing requires Sales View and Reports View. Excel and PDF downloads also require Reports Export and cover the entire filtered selection. Apply the sales register migration after the stock ledger migration.

## Phase 19 purchase register

Open **Finance → Purchase register** and filter by posting date, document type, vendor name, or reference. A purchase appears on the date its final receipt is posted, using Indian Standard Time. The report uses recorded goods amounts, GST, freight, and loading. Supplier returns reduce the goods amount and GST, while reversals restore those amounts. Imported purchase history remains available through Import & export.

Viewing requires Purchases View, Purchases View purchase prices, and Reports View. Excel and PDF downloads also require Reports Export. Apply the purchase register migration after the sales register migration.

## Phase 20 inventory availability and valuation

Open **Staff & logistics → Inventory report** for current stock on hand across the company or at a selected warehouse. Filter by category, stock status, product name, or SKU. The report includes zero-stock products even when they have never been stocked at the selected location. Status compares the selected quantity with the product's existing low-stock threshold.

Valuation uses the recorded company-wide weighted-average unit cost. Each product's stock value is rounded to two decimals before summing the filtered total. Cost fields and value sorting require Inventory View purchase prices. Viewing requires Inventory View, and Excel or PDF downloads require Inventory Export. Apply the inventory report migration after the purchase register migration.

## Phase 21 stock sales activity

Open **Staff & logistics → Stock sales activity**. Choose the sales period and warehouse, then set the minimum number of selling days for fast-moving products. The default is five selling days in the last 30 calendar days. A product is slow-moving when it has sales on fewer days than the threshold, and appears under No sales when it has no posted sales in the period. Dates use Indian Standard Time.

The report counts distinct calendar days with posted sales and shows gross quantities sold before returns. Receipts, transfers, returns and stock adjustments do not count as selling days. Current stock reflects the selected warehouse scope at the time of the report. Viewing requires Inventory View. Excel and PDF require Inventory Export. Apply the sales velocity migration after the inventory report migration.

## Phase 22 customer sales

Open **Finance → Customer sales**. The report ranks customers by net sales before GST by default and can sort by name or most recent invoice. New customers posted their first invoice in the period. Returning customers posted an invoice both before and during the period. Inactive customers have earlier invoices and no invoice in the selected period. No invoice yet means the current customer record has no posted invoice by the period end.

Sales include charges and apply customer credits and reversals on their posting dates, so a credit can reduce net sales even for an inactive customer. Dates use Indian Standard Time. Viewing requires Customers View, Sales View, and Reports View. Excel and PDF downloads require Reports Export. Apply the customer sales migration after the sales velocity migration.

## Phase 23 vendor purchasing

Open **Finance → Vendor purchasing** to rank vendors by net purchases before GST or sort by vendor name or latest completed receipt. Filter by date and vendor name. Purchases are counted once on final receipt. Supplier returns and reversals affect totals on their own posting dates. A vendor with a return or reversal can appear without a received purchase in the period.

Net purchases before GST include recorded freight and loading charges. GST and totals including GST are shown separately. The report covers operational purchase documents and uses Indian Standard Time. Viewing requires Vendors View, Purchases View, Purchases View purchase prices, and Reports View. Excel and PDF downloads require Reports Export. Apply the vendor purchasing migration after the customer sales migration.

## Phase 24 product purchases

Open **Finance → Product purchases** and choose a date range. Search by product, SKU, or current category. Orders contribute their full line quantities on the final receipt date. Supplier returns reduce net quantities and goods costs, and supplier return reversals restore them on their own posting dates. Quantities use the unit recorded on the purchase line.

Goods costs and GST use the posted line amounts. Freight and loading appear in the Purchase register. The report uses Indian Standard Time and requires Purchases View, Purchases View purchase prices, and Reports View. Excel and PDF downloads require Reports Export. Apply the product purchases migration after vendor purchasing.

## Phase 25 sales trends

Open **Finance → Sales trends** and choose Daily, Weekly, Monthly, or Yearly. Periods use Indian Standard Time and calendar dates. Weeks start on Monday. The first and last rows show the part of each period inside the selected dates. Empty periods show zero so gaps in sales remain visible.

The report uses posted invoices including charges, customer credits, and their reversals, with GST shown separately. Each document affects its posting date. Viewing requires Sales View and Reports View. Excel and PDF require Reports Export and include all periods in the selected range. Apply the sales trends migration after product purchases.

## Phase 26 purchase trends

Open **Finance → Purchase trends** and choose Daily, Weekly, Monthly, or Yearly. Fully received purchases appear on their final receipt date. Supplier returns and their reversals change net purchases and GST on their posting dates. Net purchases before GST include freight and loading.

Periods use Indian Standard Time, and weeks start on Monday. Empty periods show zero, and the first and last rows are limited to the dates selected. Viewing requires Purchases View, Purchases View purchase prices, and Reports View. Excel and PDF require Reports Export. Apply the purchase trends migration after sales trends.

## Phase 27 product and category sales

Open **Finance → Product sales** and group by Product or Category. Filter by date and search by name, SKU, or current category. Net sales and GST use posted line amounts after discounts, and credit notes and reversals affect their own posting dates. Product quantities use the unit recorded on each invoice line. Category rows show money totals because products may have different units.

With no search filter, the report shows invoice-level charges separately and reconciles to the Sales register. Viewing requires Sales View and Reports View. Excel and PDF exports require Reports Export. Purchase costs and profit remain governed by their existing permissions. Apply the product sales migration after purchase trends.

## Phase 28 action center

Open **Overview → Action center** in the side drawer, use the notification bell, or select **Review all** on the dashboard to review live items from the dashboard alert categories. Filter by queue or search by name, reference, or status. **Find record** opens the relevant module with a search already applied. Complete work in its source module, then return to the action center or refresh the queue.

The action center uses the same module permissions and Indian Standard Time deadlines as the dashboard. CRM items are visible to the assignee, creator, and staff with approval access. Open balances appear only to staff with payment access. Apply the action center migration after product sales.

## Business settings and staff workflows

Apply the business settings, staff delivery, and invoice branding migrations in order. In **Invoice settings**, set an optional trading name and logo, an invoice prefix, a default warehouse, a low-stock threshold for new products, and a higher next invoice sequence when moving from an existing numbering system. The saved prefix and number appear consistently in print, search, and reports. The next number can only move forward. Each new invoice keeps the trading name and logo selected when it was posted. The registered name still appears on the document. The default location applies to sales, receipts, and opening stock unless a location is selected explicitly. Returns and transfers use their own locations.

In **HR & staff → Salary & advances**, staff with payroll and expense permissions can record a salary payment and its expense together by selecting a payment method. Review the expense in **Expenses**. Use its standard reversal action to correct the ledger. Salary history retains the link to the originally posted expense. Advances and prior payroll entries remain staff records.

Open a partially or fully delivered shipment to attach a JPEG, PNG, or PDF. Each shipment supports ten files of up to 2 MB each. Viewing and downloading require Delivery View. Uploading also requires Delivery Edit. Files are included in database backups with the delivery records.

The notification bell shows the pending count for the current user's Action center queues. It refreshes while the portal is visible and when the tab becomes visible again.

## Launch verification

- Run `npm test` and `npm run build`. The launch regression exercises a purchase receipt, stock deduction, GST invoice, payment, payroll posting, delivery proof, and a backup restored into a fresh test database.
- In the deployed portal, use the owner and an invited test account to check real Google sign-in, invitation redemption, and the account's allowed and denied actions. Try the link with the wrong Google account first. Check the mobile menu, invoice totals, and delivery screens on a narrow screen.
- Rehearse recovery from a Supabase backup in a separate database or project. Compare invoice totals, warehouse quantities, payroll expense links, and attachment downloads. Keep the restore target isolated from live users. The local backup regression uses synthetic records.
