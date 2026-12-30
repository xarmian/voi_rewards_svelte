export interface Recipient {
	address: string | null;
	amount: string;
	note?: string;
	info: {
		balance: number;
		hasOptedIn: boolean;
		assetBalance?: number;
	} | null;
	isLoading: boolean;
	lookupId?: number;
	isValid: boolean;
	lookupError?: string | null;
}

/** A recipient in the send dialog. Its row is keyed by the id, so no two may share one. */
export interface ListedRecipient extends Recipient {
	id: number;
}
