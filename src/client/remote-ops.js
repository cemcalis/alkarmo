// Sunucu sürümünde sayfalar bu modülü "ops" olarak kullanır (derleme sırasında yönlendirilir).
// Hesaplama yapan saf işlevler yerelde çalışır; kayıt yazan işlemler sunucuya gider ve orada yetki kontrolünden geçer.
import { rpc } from './api.js';
import { OpError } from '../engine/ops.js';

export * from '../engine/ops.js';

const R = (name) => (store, actor, ...args) => rpc(name, args);
const NOT_HERE = (what) => () => { throw new OpError(`${what} sunucu sürümünde giriş ekranından yapılır.`); };

export const saveReservation = R('saveReservation');
export const correctCost = R('correctCost');
export const cancelServices = R('cancelServices');
export const setServiceStatus = R('setServiceStatus');
export const saveOpsInfo = R('saveOpsInfo');
export const savePayment = R('savePayment');
export const reversePayment = R('reversePayment');
export const verifyRest = R('verifyRest');
export const applyAdvance = R('applyAdvance');
export const saveAccount = R('saveAccount');
export const saveTransfer = R('saveTransfer');
export const saveExpense = R('saveExpense');
export const reverseExpense = R('reverseExpense');
export const addManualRate = R('addManualRate');
export const importTcmb = R('importTcmb');
export const fetchTcmb = () => rpc('fetchTcmb', []);
export const generateVouchers = R('generateVouchers');
export const setVoucherOptions = R('setVoucherOptions');
export const createInvoice = R('createInvoice');
export const convertProforma = R('convertProforma');
export const cancelDocument = R('cancelDocument');
export const markNotification = R('markNotification');
export const saveSettings = R('saveSettings');
export const createUser = R('createUser');
export const updateUser = R('updateUser');
export const resetPassword = R('resetPassword');
export const setLink = R('setLink');
export const setUserActive = R('setUserActive');
export const transferReservations = R('transferReservations');
export const saveAgency = R('saveAgency');
export const saveConcierge = R('saveConcierge');
export const saveCustomer = R('saveCustomer');
export const saveSupplier = R('saveSupplier');
export const saveTour = R('saveTour');
export const saveSeason = R('saveSeason');
export const saveTariff = R('saveTariff');
export const applyTariffChange = R('applyTariffChange');
// Sunucuya özel
export const retryNotification = R('retryNotification');
export const sendDriverWhatsApp = R('sendDriverWhatsApp');
// Kimlik doğrulama sunucuda
export const login = NOT_HERE('Giriş');
export const verify2fa = NOT_HERE('Doğrulama');
export const finishLogin = NOT_HERE('Giriş');
export const setupAdmin = NOT_HERE('Kurulum');
export const makePass = NOT_HERE('Şifre işlemi');
export const verifyPass = NOT_HERE('Şifre doğrulama');
