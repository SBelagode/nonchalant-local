export type DedupeCaptionInput = {
	mappingId: number;
	captionId: string;
	caption: string;
	imageId: string | null;
	imageUrl: string | null;
	likeCount: number | null;
};

export type DedupeCaptionEntry = DedupeCaptionInput & {
	membershipProbability?: number | null;
	outlierScore?: number | null;
};

export type DedupeBucket = {
	id: string;
	label: string;
	mappingIds: number[];
	captions: DedupeCaptionEntry[];
};

export type DedupeMethodResult = {
	method: "cosine" | "hdbscan";
	buckets: DedupeBucket[];
	other: DedupeCaptionEntry[];
	metadata: Record<string, number | string | null>;
};

export type DedupeCaptionsRequest = {
	studyId: number;
};

export type DedupeCaptionArrayResponse = Record<string, string[]>;

export type DedupeCaptionsResponse = {
	studyId: number;
	embeddingModel: string;
	embeddingDimensions: number;
	generatedAt: string;
	cosine: DedupeMethodResult;
	hdbscan: DedupeMethodResult;
};

export type DedupeBucketNameCaptionInput = {
	caption: string;
};

export type DedupeBucketNameInput = {
	id: string;
	captions: DedupeBucketNameCaptionInput[];
};

export type NameDedupeBucketsRequest = {
	buckets: DedupeBucketNameInput[];
};

export type NameDedupeBucketsResponse = {
	names: Array<{
		id: string;
		name: string;
	}>;
};
